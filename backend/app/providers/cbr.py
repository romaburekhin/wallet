"""Central Bank of Russia daily rates (https://www.cbr.ru/scripts/XML_daily.asp).

The CBR answers with the rates valid on the requested date: a weekend or holiday returns the
rates set on the previous working day (`ValCurs/@Date` says which). For a date the CBR has not
published yet (e.g. a future Saturday) it still answers with the latest rates, so a request is
refused up front when the date is later than tomorrow in Moscow, and an answer dated after the
requested date is rejected. Numbers use a comma decimal separator and are parsed as Decimal
from the string, never through float.
"""

import datetime as dt
import xml.etree.ElementTree as ET
from collections.abc import Callable, Collection
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Protocol

import httpx

CBR_URL = "https://www.cbr.ru/scripts/XML_daily.asp"
TIMEOUT = httpx.Timeout(5.0, connect=3.0)
DEADLINE_SECONDS = 8.0  # overall, on top of the per-phase httpx timeouts
_RATE_SCALE = Decimal("0.00000001")
_MAX_RATE = Decimal(10) ** 12  # NUMERIC(20,8) holds < 10^12
MOSCOW = dt.timezone(dt.timedelta(hours=3))  # no DST since 2014


class FxProviderError(Exception):
    """The rate source could not supply what was asked for."""


class CbrUnavailable(FxProviderError):
    """Network failure, bad HTTP status, an unparseable or untrustworthy answer."""


class CbrMissingCurrency(FxProviderError):
    """The answer has no rate for one of the requested currencies."""

    def __init__(self, missing: Collection[str]) -> None:
        self.missing = sorted(missing)
        super().__init__(f"CBR has no rate for {', '.join(self.missing)}")


@dataclass(frozen=True)
class RateQuote:
    """What one CBR request returned."""

    published: dt.date
    """`ValCurs/@Date`: the date the rates were set (<= the requested date)."""
    rates: dict[str, Decimal]
    """Rubles per 1 unit, for the requested currencies the answer contains."""
    missing: list[str]
    """Requested currencies the answer lacks, sorted."""


class FxRateProvider(Protocol):
    def fetch_rates(self, date: dt.date, currencies: Collection[str]) -> RateQuote:
        """One request. Raise FxProviderError if nothing trustworthy came back."""
        ...


def moscow_today() -> dt.date:
    return dt.datetime.now(MOSCOW).date()


def _decimal(text: str | None) -> Decimal:
    if text is None or not text.strip():
        raise ValueError("empty number")
    return Decimal(text.strip().replace(",", "."))


def _unit_rate(valute: ET.Element) -> Decimal:
    unit_text = valute.findtext("VunitRate")
    if unit_text is not None and unit_text.strip():
        return _decimal(unit_text)
    return _decimal(valute.findtext("Value")) / _decimal(valute.findtext("Nominal"))


def parse_rates(content: bytes, requested: dt.date, currencies: Collection[str]) -> RateQuote:
    """Rate per one unit (VunitRate, else Value / Nominal), 8 places, half-up.

    Rejects an answer dated after `requested` and rates that are not positive or are too big
    for NUMERIC(20,8).
    """
    try:
        root = ET.fromstring(content)
    except ET.ParseError as error:
        raise CbrUnavailable(f"CBR answer is not valid XML: {error}") from error
    try:
        published = dt.datetime.strptime(root.get("Date") or "", "%d.%m.%Y").date()
    except ValueError as error:
        raise CbrUnavailable("CBR answer has no valid Date") from error
    if published > requested:
        raise CbrUnavailable(
            f"CBR answered with rates dated {published.isoformat()}, "
            f"after the requested {requested.isoformat()}"
        )
    wanted = set(currencies)
    rates: dict[str, Decimal] = {}
    for valute in root.iter("Valute"):
        code = (valute.findtext("CharCode") or "").strip()
        if code not in wanted:
            continue
        try:
            rate = _unit_rate(valute)
            if not rate.is_finite() or rate <= 0 or rate >= _MAX_RATE:
                raise ValueError("out of range")
            rates[code] = rate.quantize(_RATE_SCALE, rounding=ROUND_HALF_UP)
        except (ValueError, InvalidOperation, ArithmeticError) as error:
            raise CbrUnavailable(f"CBR rate for {code} is not a usable number") from error
    return RateQuote(published, rates, sorted(wanted - set(rates)))


class CbrProvider:
    def __init__(
        self,
        client: httpx.Client | None = None,
        today: Callable[[], dt.date] = moscow_today,
        deadline: float = DEADLINE_SECONDS,
    ) -> None:
        self._client = client
        self._today = today
        self._deadline = deadline

    def _get(self, params: dict[str, str]) -> httpx.Response:
        client = self._client if self._client is not None else httpx
        response = client.get(CBR_URL, params=params, timeout=TIMEOUT)
        response.raise_for_status()
        return response

    def fetch_rates(self, date: dt.date, currencies: Collection[str]) -> RateQuote:
        if date > self._today() + dt.timedelta(days=1):
            raise CbrUnavailable(f"The CBR hasn't published rates for {date.isoformat()} yet")
        params = {"date_req": date.strftime("%d/%m/%Y")}
        executor = ThreadPoolExecutor(max_workers=1)
        try:
            response = executor.submit(self._get, params).result(timeout=self._deadline)
        except FutureTimeout as error:
            raise CbrUnavailable("CBR request timed out") from error
        except httpx.HTTPError as error:
            raise CbrUnavailable(f"CBR request failed: {error}") from error
        finally:
            executor.shutdown(wait=False)
        return parse_rates(response.content, date, currencies)
