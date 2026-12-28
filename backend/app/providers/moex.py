"""MOEX ISS prices for Russian shares, funds and bonds (https://iss.moex.com/iss, no key).

Five kinds of requests, all returning JSON blocks of `{"columns": [...], "data": [[...]]}`:

- `/securities/{secid}.json` (`boards` block): where the instrument trades. Only boards of the
  `stock` engine on the `shares` and `bonds` markets count; repo, central-counterparty, odd-lot
  and similar boards share a SECID but are not the instrument's price. The board whose
  `currencyid` equals the instrument's currency is used, else the primary board (the core
  converts a RUB quote for a non-RUB instrument; a quote is never relabelled to another currency).
- `/engines/stock/markets/{market}/boards/{board}/securities/{secid}/candles.json` with
  `interval=24` and `from`=`till`=today (only when the date is today or later, Moscow time, per
  candidate board): the live price. Today's daily candle exists only when there were trades; it
  counts when its `begin` date is today and `close` and `volume` are positive, and its `close` is
  the latest price (percent of face for a bond). Only then the securities request below gives the
  currency and face. Any failure of the live attempt, or no today candle, runs the history path
  (no trades today: the last close). The server clock (`SYSTIME`) is deliberately not trusted.
- `/history/engines/stock/markets/{market}/boards/{board}/securities/{secid}.json`
  with `from`/`till` covering `WINDOW_DAYS`: one row per day with a trade. `LEGALCLOSEPRICE`, else
  `CLOSE`. MOEX calls the rouble "SUR"; it is mapped to "RUB".
- `/engines/stock/markets/{market}/boards/{board}/securities/{secid}.json` (`securities` block):
  `FACEVALUE`, `FACEUNIT`, `CURRENCYID`; for a live quote, and for a bond with no trade in the
  window (to read its current `FACEVALUE`).
- `/engines/stock/markets/bonds/securities.json?securities=A,B` (`securities` block): maturity,
  call and put option dates of many bonds at once, one row per board. A perpetual bond has
  MATDATE "0000-00-00"; a redeemed one is not returned.

Bonds are quoted in percent of face value: price per bond = close % x FACEVALUE / 100. The face
value and its currency (`FACEUNIT`) come from the same history row, so an amortizing bond is priced
on what is left of its face. Missing or zero FACEVALUE is an error, never a zero price.

All numbers are parsed with `parse_float=Decimal`; nothing passes through float.
"""

import datetime as dt
import json
import logging
import ssl
import threading
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from functools import lru_cache
from pathlib import Path
from typing import Any
from urllib.parse import quote

import certifi
import httpx

from app.providers.cbr import moscow_today
from app.providers.prices import (
    WINDOW_DAYS,
    BondDates,
    PriceError,
    PriceProviderUnavailable,
    PriceRequest,
    Quote,
)
from app.schemas.enums import AssetClass, PriceSource

logger = logging.getLogger(__name__)

BASE_URL = "https://iss.moex.com/iss"
TIMEOUT = httpx.Timeout(10.0, connect=5.0)
MAX_WORKERS = 6
_SCALE = Decimal("0.00000001")
_MARKETS = ("shares", "bonds")
_MAIN_BOARDS = frozenset(
    {"TQBR", "TQTF", "TQTD", "TQTE", "TQIF", "TQPI", "TQCB", "TQOB", "TQOD", "TQOE", "TQIR"}
)
"""The T+ boards where an instrument normally trades; ranked first."""
_SIDE_BOARDS = frozenset({"SMAL", "SPEQ", "TQDP", "EQDP", "TQNE", "EQNE", "TQBS", "EQCC"})
"""Odd-lot, special-order, large-block and delisted-section boards: never a price source."""
_SECURITIES_PARAMS = {
    "iss.only": "securities",
    "securities.columns": "SECID,FACEVALUE,FACEUNIT,CURRENCYID",
    "iss.meta": "off",
}
_DATE_COLUMNS = ("SECID", "BOARDID", "MATDATE", "CALLOPTIONDATE", "PUTOPTIONDATE")
_DATES_CHUNK = 10
"""Ids per bond-dates request: ISS may cap the list."""
_ZERO = Decimal(0)
_HUNDRED = Decimal(100)
_RUSSIAN_ROOT_CA = Path(__file__).with_name("certs") / "russian_trusted_root_ca.pem"
"""Since 2026-11 iss.moex.com is signed by the Russian Trusted Root CA (Ministry of Digital
Development), which standard trust stores lack. The official certificate (gu-st.ru, SHA-256 pinned
in tests/test_moex_tls.py) is trusted for MOEX requests only, never for other hosts."""


@lru_cache(maxsize=1)
def moex_ssl_context() -> ssl.SSLContext:
    """The standard roots (certifi, as httpx uses by default) plus the Russian Trusted Root CA.
    Certificate and hostname checks stay on."""
    context = ssl.create_default_context(cafile=certifi.where())
    context.load_verify_locations(cafile=_RUSSIAN_ROOT_CA)
    return context


def moex_client() -> httpx.Client:
    """An HTTP client for MOEX ISS that verifies against `moex_ssl_context()`."""
    return httpx.Client(verify=moex_ssl_context())


class _InstrumentError(Exception):
    """Something is wrong with one instrument's answer; becomes a PriceError."""


def _currency(code: str | None) -> str | None:
    """MOEX's currency code to ISO: the rouble is "SUR"."""
    if not code or not code.strip():
        return None
    code = code.strip().upper()
    return "RUB" if code == "SUR" else code


def _decimal(value: Any) -> Decimal | None:
    if value is None or isinstance(value, bool | float):
        return None  # a float means the JSON was not parsed with parse_float=Decimal
    try:
        number = Decimal(str(value))
    except InvalidOperation:
        return None
    return number if number.is_finite() else None


def _positive(value: Any) -> Decimal | None:
    number = _decimal(value)
    return number if number is not None and number > _ZERO else None


def _rows(payload: dict[str, Any], block: str) -> list[dict[str, Any]]:
    content = payload.get(block)
    if not isinstance(content, dict):
        return []
    columns = content.get("columns") or []
    return [dict(zip(columns, row, strict=False)) for row in content.get("data") or []]


def _in_window(rows: list[dict[str, Any]], date: dt.date) -> list[tuple[dt.date, dict[str, Any]]]:
    start = date - dt.timedelta(days=WINDOW_DAYS)
    dated: list[tuple[dt.date, dict[str, Any]]] = []
    for row in rows:
        try:
            day = dt.date.fromisoformat(str(row.get("TRADEDATE")))
        except ValueError:
            continue
        if start <= day <= date:
            dated.append((day, row))
    return sorted(dated, key=lambda item: item[0])


def _close(row: dict[str, Any]) -> Decimal | None:
    legal = _positive(row.get("LEGALCLOSEPRICE"))
    return legal if legal is not None else _positive(row.get("CLOSE"))


def _no_quote(date: dt.date) -> PriceError:
    return PriceError(f"no quote on or before {date.isoformat()}")


def _is_bond(asset_class: AssetClass | str) -> bool:
    return asset_class == AssetClass.BOND


def _round(value: Decimal) -> Decimal:
    return value.quantize(_SCALE, rounding=ROUND_HALF_UP)


def _face_error(secid: object) -> PriceError:
    return PriceError(f"MOEX has no usable FACEVALUE for {secid}")


def parse_history(
    payload: dict[str, Any], date: dt.date, ccy: str, asset_class: AssetClass | str
) -> Quote | PriceError:
    """The last quote on or before `date` (within `WINDOW_DAYS`) from a MOEX history answer.

    `payload` is the parsed history response (numbers as Decimal). For a bond, a `securities`
    block (FACEVALUE, FACEUNIT, CURRENCYID) may be merged into it: it is used only when no row in
    the window has a price, to price the bond at its face value. `ccy` is the instrument currency
    (used for messages; the quote's currency is the one MOEX reports).
    """
    window = _in_window(_rows(payload, "history"), date)
    priced = [(day, row, close) for day, row in window if (close := _close(row)) is not None]
    bond = _is_bond(asset_class)
    if not priced:
        return _face_value_quote(payload, window, date) if bond else _no_quote(date)
    day, row, close = priced[-1]
    if not bond:
        currency = _currency(row.get("CURRENCYID"))
        if currency is None:
            return PriceError(f"MOEX gave no currency for the {day.isoformat()} quote ({ccy})")
        return Quote(_round(close), currency, day, PriceSource.MOEX)
    face = _positive(row.get("FACEVALUE"))
    currency = _currency(row.get("FACEUNIT")) or _currency(row.get("CURRENCYID"))
    if face is None:
        return _face_error(row.get("SECID"))
    if currency is None:
        return PriceError(f"MOEX gave no currency for {row.get('SECID')}")
    return Quote(_round(close * face / _HUNDRED), currency, day, PriceSource.MOEX, face_value=face)


def today_close(candles: dict[str, Any], today: dt.date) -> Decimal | None:
    """The close of today's daily candle, or None.

    A candle counts only when its `begin` date is `today` (the candle carries its date, unlike
    the server clock) and both `close` and `volume` are positive: today's candle exists only when
    there were trades. A bond's close is percent of face.
    """
    found: Decimal | None = None
    for row in _rows(candles, "candles"):
        try:
            day = dt.date.fromisoformat(str(row.get("begin"))[:10])
        except ValueError:
            continue
        close = _positive(row.get("close"))
        if day == today and close is not None and _positive(row.get("volume")) is not None:
            found = close
    return found


def parse_today_candle(
    candles: dict[str, Any],
    securities: dict[str, Any],
    today: dt.date,
    ccy: str,
    asset_class: AssetClass | str,
) -> Quote | None:
    """The live price: today's candle close priced with the `securities` block, or None.

    A share or fund is priced at the close in `CURRENCYID`. A bond is priced at
    close x FACEVALUE / 100 in `FACEUNIT` (else `CURRENCYID`) with `face_value` set. No today
    candle, or a missing face or currency, gives None and the caller uses the history path.
    `ccy` is the instrument currency, unused: the quote carries the currency MOEX reports.
    """
    close = today_close(candles, today)
    if close is None:
        return None
    info = next(iter(_rows(securities, "securities")), {})
    if not _is_bond(asset_class):
        currency = _currency(info.get("CURRENCYID"))
        if currency is None:
            return None
        return Quote(_round(close), currency, today, PriceSource.MOEX)
    face = _positive(info.get("FACEVALUE"))
    currency = _currency(info.get("FACEUNIT")) or _currency(info.get("CURRENCYID"))
    if face is None or currency is None:
        return None
    return Quote(
        _round(close * face / _HUNDRED), currency, today, PriceSource.MOEX, face_value=face
    )


def _face_value_quote(
    payload: dict[str, Any], window: list[tuple[dt.date, dict[str, Any]]], date: dt.date
) -> Quote | PriceError:
    """A bond with no trade in the window: its face value, from the securities block."""
    rows = _rows(payload, "securities")
    source = rows[0] if rows else None
    if source is None and window:
        source = window[-1][1]  # a history row without a price still carries the face
    if source is None:
        return _no_quote(date)
    face = _positive(source.get("FACEVALUE"))
    if face is None:
        return _face_error(source.get("SECID"))
    currency = _currency(source.get("FACEUNIT")) or _currency(source.get("CURRENCYID"))
    if currency is None:
        return PriceError(f"MOEX gave no currency for {source.get('SECID')}")
    return Quote(
        _round(face), currency, date, PriceSource.MOEX, face_value=face, at_face_value=True
    )


def _has_priced_row(payload: dict[str, Any], date: dt.date) -> bool:
    return any(_close(row) is not None for _, row in _in_window(_rows(payload, "history"), date))


def _main(row: dict[str, Any]) -> bool:
    return row.get("boardid") in _MAIN_BOARDS


def _candidate_boards(
    payload: dict[str, Any], secid: str, ccy: str, date: dt.date, bond: bool
) -> list[dict[str, Any]]:
    """Boards to try, best first. Only `stock` engine boards on the shares/bonds markets, minus
    side boards (odd-lot etc.); repo and negotiated-deals boards are other markets.

    Shares and funds: boards trading in `ccy`, main boards (TQBR, TQTF, ...) and the primary one
    first; if none trades in `ccy`, the primary board. Bonds are quoted in % of face, so the
    board currency does not matter: the primary board first, then the other live bond boards.
    """
    stock = [
        row
        for row in _rows(payload, "boards")
        if row.get("engine") == "stock"
        and row.get("market") in _MARKETS
        and row.get("boardid") not in _SIDE_BOARDS
    ]
    if not stock:
        raise _InstrumentError(f"{secid} not found on MOEX")
    start = (date - dt.timedelta(days=WINDOW_DAYS)).isoformat()

    def live(row: dict[str, Any]) -> bool:
        first, last = row.get("history_from"), row.get("history_till")
        if first and last:
            return str(first) <= date.isoformat() and str(last) >= start
        return bool(row.get("is_traded"))

    pool = [row for row in stock if live(row)] or stock
    if bond:
        return sorted(pool, key=lambda row: (not row.get("is_primary"), not _main(row)))
    matching = [row for row in pool if _currency(row.get("currencyid")) == _currency(ccy)]
    if matching:
        return sorted(matching, key=lambda row: (not _main(row), not row.get("is_primary")))
    primary = [row for row in pool if row.get("is_primary")] or [
        row for row in stock if row.get("is_primary")
    ]
    return primary[:1] or pool[:1]


def _date(value: Any) -> dt.date | None:
    """An ISS date; None for "no date" (null, "" or "0000-00-00", a perpetual bond). Raises
    ValueError for anything else unreadable: unknown is not the same as "no date"."""
    if value is None or value in ("", "0000-00-00"):
        return None
    if not isinstance(value, str):
        raise ValueError("not a date string")
    return dt.date.fromisoformat(value)


def parse_bond_dates(payload: dict[str, Any]) -> dict[str, BondDates] | None:
    """Dates by upper-cased SECID, from the main board's row when there are several boards. A
    bond with an unreadable date is left out. None when the answer lacks a column."""
    block = payload.get("securities")
    if not isinstance(block, dict) or not set(_DATE_COLUMNS) <= set(block.get("columns") or []):
        return None
    rows = sorted(_rows(payload, "securities"), key=lambda row: row.get("BOARDID") in _MAIN_BOARDS)
    chosen = {str(row.get("SECID")).upper(): row for row in rows}  # a main-board row wins
    dates: dict[str, BondDates] = {}
    for secid, row in chosen.items():
        try:
            dates[secid] = BondDates(
                maturity=_date(row.get("MATDATE")),
                put=_date(row.get("PUTOPTIONDATE")),
                call=_date(row.get("CALLOPTIONDATE")),
            )
        except ValueError:
            logger.warning("MOEX gave an unreadable date for a bond; its stored dates are kept")
    return dates


@dataclass(frozen=True)
class MoexSecurity:
    """What MOEX says an instrument is: used once, by the price-source mapping script."""

    secid: str
    isin: str | None
    board: str
    market: str
    currency: str | None
    facevalue: Decimal | None


def find_security(
    query: str, client: httpx.Client, base_url: str = BASE_URL
) -> MoexSecurity | None:
    """Look an instrument up by exact SECID or ISIN; None when MOEX does not list it.

    `/securities.json?q=` finds candidates (traded ones first), `/securities/{secid}.json` gives
    the primary stock board (market, currency) and, for bonds, FACEVALUE/FACEUNIT. Network
    trouble raises PriceProviderUnavailable. Only the query string leaves the machine.
    """
    wanted = query.strip().upper()
    if not wanted:
        return None
    provider = MoexProvider(client, base_url)
    try:
        found = provider._get("/securities.json", {"q": wanted, "iss.meta": "off"})
        matches = [
            row
            for row in _rows(found, "securities")
            if wanted in (str(row.get("secid") or "").upper(), str(row.get("isin") or "").upper())
        ]
        if not matches:
            return None
        row = sorted(matches, key=lambda item: not item.get("is_traded"))[0]
        secid = str(row["secid"])
        detail = provider._get(f"/securities/{quote(secid, safe='')}.json", {"iss.meta": "off"})
    except _InstrumentError:
        return None
    boards = [
        board
        for board in _rows(detail, "boards")
        if board.get("engine") == "stock"
        and board.get("market") in _MARKETS
        and board.get("boardid") not in _SIDE_BOARDS
    ]
    if not boards:
        return None
    primary = sorted(boards, key=lambda b: (not b.get("is_primary"), not _main(b)))[0]
    described = {str(r.get("name")): r.get("value") for r in _rows(detail, "description")}
    isin = described.get("ISIN") or row.get("isin")
    face = _positive(described.get("FACEVALUE"))
    currency = _currency(described.get("FACEUNIT")) or _currency(primary.get("currencyid"))
    return MoexSecurity(
        secid=secid,
        isin=str(isin) if isin else None,
        board=str(primary["boardid"]),
        market=str(primary["market"]),
        currency=currency,
        facevalue=face,
    )


class MoexProvider:
    source = PriceSource.MOEX

    def __init__(
        self,
        client: httpx.Client | None = None,
        base_url: str = BASE_URL,
        max_workers: int = MAX_WORKERS,
        today: Callable[[], dt.date] = moscow_today,
    ) -> None:
        self._client = client
        self._today = today
        self._base_url = base_url.rstrip("/")
        self._max_workers = max(1, max_workers)

    def _get(self, path: str, params: dict[str, str]) -> dict[str, Any]:
        """One JSON answer. 5xx, 429 and network trouble are retried once, then the source is
        down; anything else wrong with the answer concerns only this instrument."""
        url = f"{self._base_url}{path}"
        last = "no answer"
        for _attempt in range(2):
            try:
                if self._client is not None:
                    response = self._client.get(url, params=params, timeout=TIMEOUT)
                else:
                    response = httpx.get(
                        url, params=params, timeout=TIMEOUT, verify=moex_ssl_context()
                    )
            except httpx.TransportError as error:  # timeouts, connection errors
                last = f"{type(error).__name__}: {error}"
                continue
            if response.status_code >= 500 or response.status_code == 429:
                last = f"HTTP {response.status_code}"
                continue
            if response.status_code >= 400:
                raise _InstrumentError(f"MOEX answered HTTP {response.status_code} for {path}")
            try:
                data = json.loads(response.content, parse_float=Decimal)
            except ValueError as error:
                raise _InstrumentError(f"MOEX answer for {path} is not JSON") from error
            if not isinstance(data, dict):
                raise _InstrumentError(f"MOEX answer for {path} has an unexpected shape")
            return data
        raise PriceProviderUnavailable(f"MOEX is not answering ({last})")

    def fetch(
        self, requests: Sequence[PriceRequest], date: dt.date
    ) -> dict[int, Quote | PriceError]:
        """Instruments are processed concurrently (`max_workers` threads, one shared client).

        One instrument's trouble stays its own PriceError. The source counts as down, and
        PriceProviderUnavailable is raised, only when every instrument hit a source-down failure;
        otherwise the failed ones carry its message as a PriceError.
        """
        boards_cache: dict[str, dict[str, Any]] = {}  # a racing duplicate lookup is harmless
        today = self._today()  # once per batch: a batch straddling midnight stays consistent
        live_down = threading.Event()  # set by the first source-down failure of the live path

        def one(item: PriceRequest) -> Quote | PriceError | PriceProviderUnavailable:
            try:
                return self._fetch_one(item, date, today, boards_cache, live_down)
            except _InstrumentError as error:
                return PriceError(str(error))
            except PriceProviderUnavailable as error:
                return error

        if not requests:
            return {}
        with ThreadPoolExecutor(max_workers=min(self._max_workers, len(requests))) as pool:
            outcomes = list(pool.map(one, requests))
        down = [o for o in outcomes if isinstance(o, PriceProviderUnavailable)]
        if len(down) == len(outcomes):
            raise down[0]
        return {
            item.instrument_id: PriceError(str(outcome))
            if isinstance(outcome, PriceProviderUnavailable)
            else outcome
            for item, outcome in zip(requests, outcomes, strict=True)
        }

    def fetch_bond_dates(self, secids: Sequence[str]) -> dict[str, BondDates]:
        """Dates of the bonds MOEX returns, keyed by the requested SECID, `_DATES_CHUNK` ids per
        request. A chunk that fails is logged and left out; the others still answer."""
        wanted = sorted({secid for secid in secids if secid and "," not in secid})
        chunks = [wanted[i : i + _DATES_CHUNK] for i in range(0, len(wanted), _DATES_CHUNK)]
        if not chunks:
            return {}
        found: dict[str, BondDates] = {}
        with ThreadPoolExecutor(max_workers=min(self._max_workers, len(chunks))) as pool:
            for answer in pool.map(self._bond_dates_chunk, chunks):
                found |= answer
        return found

    def _bond_dates_chunk(self, secids: Sequence[str]) -> dict[str, BondDates]:
        try:
            payload = self._get(
                "/engines/stock/markets/bonds/securities.json",
                {
                    "securities": ",".join(secids),
                    "iss.only": "securities",
                    "iss.meta": "off",
                    "securities.columns": ",".join(_DATE_COLUMNS),
                },
            )
        except (PriceProviderUnavailable, _InstrumentError) as error:
            logger.warning("Could not fetch bond dates: %s", error)
            return {}
        dates = parse_bond_dates(payload)
        if dates is None:
            logger.warning("Could not fetch bond dates: the MOEX answer has an unexpected shape")
            return {}
        return {secid: dates[secid.upper()] for secid in secids if secid.upper() in dates}

    def _fetch_one(
        self,
        item: PriceRequest,
        date: dt.date,
        today: dt.date,
        boards_cache: dict[str, dict[str, Any]],
        live_down: threading.Event,
    ) -> Quote | PriceError:
        secid = item.external_id
        if secid not in boards_cache:
            boards_cache[secid] = self._get(
                f"/securities/{quote(secid, safe='')}.json", {"iss.meta": "off"}
            )
        bond = _is_bond(item.asset_class)
        boards = _candidate_boards(boards_cache[secid], secid, item.ccy, date, bond)
        if date >= today and not live_down.is_set():
            for board in boards:
                live = self._live(
                    item, str(board["market"]), str(board["boardid"]), today, live_down
                )
                if live_down.is_set():
                    break
                if live is not None:
                    return live
        error: PriceError | None = None
        first: tuple[str, str, dict[str, Any]] | None = None
        for board in boards:
            market, board_id = str(board["market"]), str(board["boardid"])
            payload = self._history(secid, market, board_id, date)
            if not _has_priced_row(payload, date):
                first = first or (market, board_id, payload)
                continue
            result = parse_history(payload, date, item.ccy, item.asset_class)
            if isinstance(result, Quote):
                return result
            error = error or result
        if error is not None:
            return error  # trades exist but the row is unusable: no face-value guess over that
        if bond and first is not None:
            # last resort: no board has a trade in the window, so the bond is worth its face
            market, board_id, payload = first
            payload = payload | self._get(
                f"/engines/stock/markets/{market}/boards/{board_id}/securities/"
                f"{quote(secid, safe='')}.json",
                _SECURITIES_PARAMS,
            )
            return parse_history(payload, date, item.ccy, item.asset_class)
        return _no_quote(date)

    def _live(
        self,
        item: PriceRequest,
        market: str,
        board: str,
        today: dt.date,
        live_down: threading.Event,
    ) -> Quote | None:
        """Today's price on one board; any trouble here is None (the history path decides).

        A source-down failure (5xx, 429, timeout after the retry) also sets `live_down`, so the
        rest of the batch skips the live attempt instead of waiting on the same dead endpoint.
        """
        path = f"/engines/stock/markets/{market}/boards/{board}/securities/"
        secid = quote(item.external_id, safe="")
        try:
            candles = self._get(
                f"{path}{secid}/candles.json",
                {
                    "interval": "24",
                    "from": today.isoformat(),
                    "till": today.isoformat(),
                    "iss.meta": "off",
                },
            )
            if today_close(candles, today) is None:
                return None
            securities = self._get(f"{path}{secid}.json", _SECURITIES_PARAMS)
        except PriceProviderUnavailable:
            live_down.set()
            return None
        except _InstrumentError:
            return None
        return parse_today_candle(candles, securities, today, item.ccy, item.asset_class)

    def _history(self, secid: str, market: str, board: str, date: dt.date) -> dict[str, Any]:
        return self._get(
            f"/history/engines/stock/markets/{market}/boards/{board}/securities/"
            f"{quote(secid, safe='')}.json",
            {
                "from": (date - dt.timedelta(days=WINDOW_DAYS)).isoformat(),
                "till": date.isoformat(),
                "iss.meta": "off",
            },
        )
