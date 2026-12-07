"""Yahoo Finance daily closes for US shares (unofficial chart API, no key).

`GET /v8/finance/chart/{ticker}?period1&period2&interval=1d` answers with parallel arrays:
`result[0].timestamp` (bar start, unix seconds) and `result[0].indicators.quote[0].close`
(null on a holiday). The price is the last non-null close whose
exchange-local date (`meta.exchangeTimezoneName`) is on or before the requested date and no
older than WINDOW_DAYS. While the session is open the today bar carries the live price in
`close`; it is used, so a check-in dated today gets the current price (last trade while the market
trades, else the last close), and a past date is unaffected (a past Moscow date stays past on
every exchange used here because none of them trades beyond Moscow midnight). The quote carries
`meta.currency` as is (London shares come in pence, "GBp"); the caller decides what to do with a
currency that differs from the instrument's.

Yahoo answers an unknown ticker with 404 and a `chart.error` body: that is an error for that
row. A 429 / 401 / 403, a 5xx or a network failure moves on to the next host (query1, then query2),
and only when every host failed is the whole source unusable.
Numbers are parsed with `parse_float=Decimal`, never through float.
"""

import datetime as dt
from collections.abc import Sequence
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any
from urllib.parse import quote as url_quote
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx

from app.providers.prices import (
    WINDOW_DAYS,
    PriceError,
    PriceProviderUnavailable,
    PriceRequest,
    Quote,
)
from app.schemas.enums import PriceSource

BASE_URLS = (
    "https://query1.finance.yahoo.com/v8/finance/chart",
    "https://query2.finance.yahoo.com/v8/finance/chart",
)
TIMEOUT = httpx.Timeout(10.0, connect=5.0)
USER_AGENT = "Mozilla/5.0"  # a fuller Chrome string gets 429 from query1 more often
_PRICE_SCALE = Decimal("0.0001")  # ticks are 0.01 (0.0001 under $1); finer digits are float32 noise
_MAX_PRICE = Decimal(10) ** 12  # sanity cap against junk, far below what NUMERIC(24,8) holds


def _midnight_utc(day: dt.date) -> int:
    return int(dt.datetime(day.year, day.month, day.day, tzinfo=dt.UTC).timestamp())


def _price(value: Any) -> Decimal | None:
    """A usable close as a rounded Decimal, or None (null, junk, not positive, too big)."""
    if isinstance(value, bool) or not isinstance(value, Decimal | int):
        return None  # null, junk, or a float that already lost precision
    try:
        number = Decimal(value)
        if not number.is_finite() or number <= 0 or number >= _MAX_PRICE:
            return None
        return number.quantize(_PRICE_SCALE, rounding=ROUND_HALF_UP)
    except (InvalidOperation, ArithmeticError, ValueError):
        return None


def _error_message(payload: dict[str, Any]) -> str | None:
    error = payload.get("chart", {}).get("error")
    if not error:
        return None
    if isinstance(error, dict):
        text = error.get("description") or error.get("code")
        if text:
            return f"Yahoo: {text}"
    return "Yahoo returned an error"


def parse_chart(payload: dict[str, Any], date: dt.date, ccy: str) -> Quote | PriceError:
    """The last non-null close on or before `date` (exchange-local) within WINDOW_DAYS.

    While the exchange is open, today's bar carries the live price in `close`; it is used like
    any other bar (the quote's `price_date` is that bar's exchange-local date). A past `date`
    never reaches a later bar.

    `ccy` is the instrument's currency; it is not used to pick or convert the price (the Quote
    carries Yahoo's own currency), only to word errors.
    """
    try:
        chart = payload["chart"]
        message = _error_message(payload)
        if message:
            return PriceError(message)
        result = chart["result"][0]
        meta = result["meta"]
    except (KeyError, IndexError, TypeError, AttributeError):
        return PriceError("Yahoo answer has an unexpected shape")
    currency = meta.get("currency")
    if not isinstance(currency, str) or not currency:
        return PriceError("Yahoo answer has no currency")
    try:
        zone = ZoneInfo(str(meta.get("exchangeTimezoneName")))
    except (ZoneInfoNotFoundError, ValueError, TypeError):
        return PriceError("Yahoo answer has no usable exchange time zone")
    try:
        timestamps = result.get("timestamp") or []
        closes = result["indicators"]["quote"][0]["close"] or []
    except (KeyError, IndexError, TypeError, AttributeError):
        return PriceError("Yahoo answer has no price bars")

    oldest = date - dt.timedelta(days=WINDOW_DAYS)
    best: tuple[dt.date, int, Decimal] | None = None
    for stamp, close in zip(timestamps, closes, strict=False):
        price = _price(close)
        if price is None or isinstance(stamp, bool) or not isinstance(stamp, int):
            continue
        local = dt.datetime.fromtimestamp(stamp, tz=zone).date()
        if not oldest <= local <= date:
            continue
        if best is None or (local, stamp) > best[:2]:
            best = (local, stamp, price)
    if best is None:
        return PriceError(f"no quote on or before {date.isoformat()}")
    return Quote(best[2], currency, best[0], PriceSource.YAHOO)


class _RateLimited(PriceProviderUnavailable):
    """Every host answered 429."""


class YahooProvider:
    source = PriceSource.YAHOO

    def __init__(
        self,
        client: httpx.Client | None = None,
        base_urls: tuple[str, ...] = BASE_URLS,
    ) -> None:
        if not base_urls:
            raise ValueError("at least one base URL is required")
        self._client = client
        self._base_urls = tuple(url.rstrip("/") for url in base_urls)
        self._preferred = 0  # the host that answered last; a dead host is not retried per ticker

    def _get(self, client: httpx.Client, ticker: str, date: dt.date) -> httpx.Response:
        """One attempt per host, the last good host first. Returns a 200 or 404 response; raises
        PriceProviderUnavailable when every host refused or failed."""
        path = f"/{url_quote(ticker, safe='')}"
        params = {
            "period1": str(_midnight_utc(date - dt.timedelta(days=WINDOW_DAYS))),
            "period2": str(_midnight_utc(date + dt.timedelta(days=1))),
            "interval": "1d",
        }
        count = len(self._base_urls)
        failures: list[str] = []
        for offset in range(count):
            index = (self._preferred + offset) % count
            try:
                response = client.get(
                    self._base_urls[index] + path,
                    params=params,
                    headers={"User-Agent": USER_AGENT},
                    timeout=TIMEOUT,
                )
            except httpx.HTTPError as error:
                failures.append(f"Yahoo request failed: {type(error).__name__}")
                continue
            status = response.status_code
            if status == 429:
                failures.append("Yahoo rate limit reached (429)")
            elif status >= 500 or status in (401, 403):
                failures.append(f"Yahoo answered {status}")
            else:
                self._preferred = index
                return response
        if all(text.endswith("(429)") for text in failures):
            raise _RateLimited(failures[0])
        raise PriceProviderUnavailable(
            failures[0] if len(set(failures)) == 1 else "; ".join(failures)
        )

    def _one(
        self, client: httpx.Client, request: PriceRequest, date: dt.date
    ) -> Quote | PriceError:
        response = self._get(client, request.external_id, date)
        try:
            payload = response.json(parse_float=Decimal)
        except ValueError:
            return PriceError(f"Yahoo answered {response.status_code} without data")
        if not isinstance(payload, dict):
            return PriceError("Yahoo answer has an unexpected shape")
        if response.status_code >= 400 and _error_message(payload) is None:
            return PriceError(f"Yahoo answered {response.status_code}")
        return parse_chart(payload, date, request.ccy)

    def fetch(
        self, requests: Sequence[PriceRequest], date: dt.date
    ) -> dict[int, Quote | PriceError]:
        if not requests:
            return {}
        client = self._client if self._client is not None else httpx.Client()
        results: dict[int, Quote | PriceError] = {}
        try:
            for request in requests:
                try:
                    results[request.instrument_id] = self._one(client, request, date)
                except _RateLimited:
                    if not any(isinstance(value, Quote) for value in results.values()):
                        raise
                    # Partial batch: keep what was priced, the rest fail as rate limited.
                    for rest in requests:
                        results.setdefault(rest.instrument_id, PriceError("rate limited"))
                    break
            return results
        finally:
            if self._client is None:
                client.close()
