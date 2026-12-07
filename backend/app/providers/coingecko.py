"""CoinGecko crypto prices (https://api.coingecko.com/api/v3, free tier, no key).

`/coins/{id}/history?date=dd-mm-yyyy&localization=false` returns the coin's price for that UTC
day in every currency under `market_data.current_price` (lowercase codes). The free tier allows
about 5-15 calls a minute and history only for the last 365 days, so requests go one after
another with a pause between them. A 429 waits and retries once; if it repeats, the instrument
and all that follow report "rate limited". Prices are read from the JSON text as Decimal
(`parse_float=Decimal`), never through float. Only coin ids and dates leave the machine.
"""

import datetime as dt
import json
import time
from collections.abc import Callable, Sequence
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.parse import quote

import httpx

from app.providers.prices import PriceError, PriceProviderUnavailable, PriceRequest, Quote
from app.schemas.enums import PriceSource

BASE_URL = "https://api.coingecko.com/api/v3"
TIMEOUT = httpx.Timeout(10.0, connect=5.0)
RATE_LIMIT_WAIT_S = 30.0
MAX_RETRY_AFTER_S = 65.0


def utc_today() -> dt.date:
    return dt.datetime.now(dt.UTC).date()


def parse_history(payload: dict[str, Any], date: dt.date, ccy: str) -> Quote | PriceError:
    """The price in `ccy` from a `/coins/{id}/history` payload parsed with `parse_float=Decimal`.

    A coin without data for that day (not listed yet) has no `market_data`.
    """
    market_data = payload.get("market_data")
    prices = market_data.get("current_price") if isinstance(market_data, dict) else None
    if not isinstance(prices, dict):
        return PriceError(f"CoinGecko has no price data for {date.isoformat()}")
    raw = prices.get(ccy.lower())
    if raw is None:
        return PriceError(f"CoinGecko has no {ccy.upper()} price for {date.isoformat()}")
    if isinstance(raw, float | bool):
        return PriceError("CoinGecko price was not parsed as an exact number")
    try:
        price = Decimal(raw)
    except (InvalidOperation, TypeError, ValueError):
        return PriceError(f"CoinGecko price for {ccy.upper()} is not a number")
    if not price.is_finite() or price <= 0:
        return PriceError(f"CoinGecko price for {ccy.upper()} is not positive")
    return Quote(price=price, ccy=ccy.upper(), price_date=date, source=PriceSource.COINGECKO)


def _error_text(response: httpx.Response) -> str:
    """CoinGecko's own message from an error body, if it has one."""
    try:
        body = json.loads(response.text)
    except ValueError:
        return ""
    status = body.get("error", body) if isinstance(body, dict) else {}
    status = status.get("status", status) if isinstance(status, dict) else {}
    message = status.get("error_message") if isinstance(status, dict) else None
    return message if isinstance(message, str) else ""


def list_coin_ids(client: httpx.Client, base_url: str = BASE_URL) -> set[str]:
    """Every coin id CoinGecko knows (`/coins/list`), to validate stored ids."""
    try:
        response = client.get(f"{base_url}/coins/list", timeout=TIMEOUT)
        response.raise_for_status()
        return {str(coin["id"]) for coin in response.json()}
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as error:
        raise PriceProviderUnavailable(f"CoinGecko coin list failed: {error}") from error


class CoinGeckoProvider:
    source = PriceSource.COINGECKO

    def __init__(
        self,
        client: httpx.Client | None = None,
        base_url: str = BASE_URL,
        pause_s: float = 2.5,
        today: Callable[[], dt.date] = utc_today,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._client = client
        self._base_url = base_url
        self._pause_s = pause_s
        self._today = today
        self._sleep = sleep

    def _get(self, url: str, params: dict[str, str] | None = None) -> httpx.Response:
        """One request; a 5xx or network failure is retried once, then the source is down."""
        client = self._client if self._client is not None else httpx
        for attempt in (1, 2):
            try:
                response = client.get(url, params=params, timeout=TIMEOUT)
            except httpx.HTTPError as error:
                if attempt == 2:
                    raise PriceProviderUnavailable(f"CoinGecko request failed: {error}") from error
                continue
            if response.status_code >= 500:
                if attempt == 2:
                    raise PriceProviderUnavailable(f"CoinGecko answered {response.status_code}")
                continue
            return response
        raise AssertionError("unreachable")

    def _wait_after_429(self, response: httpx.Response) -> None:
        try:
            wait = float(response.headers.get("retry-after", ""))
        except ValueError:
            wait = RATE_LIMIT_WAIT_S
        self._sleep(min(max(wait, 0.0), MAX_RETRY_AFTER_S))

    def _fetch_one(self, request: PriceRequest, date: dt.date) -> Quote | PriceError | None:
        """None means rate limited even after the retry."""
        url = f"{self._base_url}/coins/{quote(request.external_id, safe='')}/history"
        params = {"date": date.strftime("%d-%m-%Y"), "localization": "false"}
        response = self._get(url, params)
        if response.status_code == 429:
            self._wait_after_429(response)
            response = self._get(url, params)
            if response.status_code == 429:
                return None
        if response.status_code == 404:
            return PriceError(f"CoinGecko does not know coin '{request.external_id}'")
        if response.status_code != 200:
            detail = _error_text(response)
            suffix = f": {detail}" if detail else ""
            return PriceError(f"CoinGecko answered {response.status_code}{suffix}")
        try:
            payload = json.loads(response.text, parse_float=Decimal)
        except ValueError:
            return PriceError("CoinGecko answer is not valid JSON")
        if not isinstance(payload, dict):
            return PriceError("CoinGecko answer has an unexpected shape")
        return parse_history(payload, date, request.ccy)

    def _fetch_batch(
        self, requests: Sequence[PriceRequest], date: dt.date
    ) -> dict[int, Quote | PriceError]:
        """Today's prices for every coin in one `/simple/price` request."""
        ids = sorted({request.external_id for request in requests})
        currencies = sorted({request.ccy.lower() for request in requests})
        # Built by hand so every coin id is encoded on its own and only commas separate them.
        query = (
            f"ids={','.join(quote(i, safe='') for i in ids)}"
            f"&vs_currencies={','.join(quote(c, safe='') for c in currencies)}&precision=full"
        )
        url = f"{self._base_url}/simple/price?{query}"
        response = self._get(url)
        if response.status_code == 429:
            self._wait_after_429(response)
            response = self._get(url)
        failure: PriceError | None = None
        payload: Any = None
        if response.status_code == 429:
            failure = PriceError("rate limited")
        elif response.status_code != 200:
            detail = _error_text(response)
            suffix = f": {detail}" if detail else ""
            failure = PriceError(f"CoinGecko answered {response.status_code}{suffix}")
        else:
            try:
                payload = json.loads(response.text, parse_float=Decimal)
            except ValueError:
                failure = PriceError("CoinGecko answer is not valid JSON")
            else:
                if not isinstance(payload, dict):
                    failure = PriceError("CoinGecko answer has an unexpected shape")
        if failure is not None:
            return {request.instrument_id: failure for request in requests}
        results: dict[int, Quote | PriceError] = {}
        for request in requests:
            prices = payload.get(request.external_id)
            if not isinstance(prices, dict):
                results[request.instrument_id] = PriceError(
                    f"CoinGecko has no price for coin '{request.external_id}'"
                )
                continue
            # Same parsing and checks as the history path.
            results[request.instrument_id] = parse_history(
                {"market_data": {"current_price": prices}}, date, request.ccy
            )
        return results

    def fetch(
        self, requests: Sequence[PriceRequest], date: dt.date
    ) -> dict[int, Quote | PriceError]:
        today = self._today()
        if date > today + dt.timedelta(days=1):
            error = PriceError(f"{date.isoformat()} is in the future; there is no price yet")
            return {request.instrument_id: error for request in requests}
        # Snapshot dates are Moscow dates: up to 3 hours ahead of UTC, so one day ahead is
        # clamped to the UTC day.
        date = min(date, today)
        if date == today:
            return self._fetch_batch(requests, date) if requests else {}
        results: dict[int, Quote | PriceError] = {}
        for index, request in enumerate(requests):
            if index > 0 and self._pause_s > 0:
                self._sleep(self._pause_s)
            outcome = self._fetch_one(request, date)
            if outcome is None:
                for rest in requests[index:]:
                    results[rest.instrument_id] = PriceError("rate limited")
                break
            results[request.instrument_id] = outcome
        return results
