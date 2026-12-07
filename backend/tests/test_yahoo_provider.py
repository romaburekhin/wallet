"""Yahoo provider: parsing recorded-shape chart answers and error handling, no network."""

import copy
import datetime as dt
import json
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.providers.prices import (
    PriceError,
    PriceProviderUnavailable,
    PriceRequest,
    Quote,
)
from app.providers.yahoo import YahooProvider
from app.providers.yahoo import parse_chart as parse_chart_at
from app.schemas.enums import AssetClass, PriceSource

D = Decimal
FIXTURES = Path(__file__).parent / "fixtures" / "prices"


def _parse(payload: dict[str, Any], date: dt.date, ccy: str) -> Quote | PriceError:
    return parse_chart_at(payload, date, ccy)


def _load(name: str) -> dict[str, Any]:
    return json.loads((FIXTURES / name).read_text(), parse_float=Decimal)


def _chart(
    timestamps: list[int],
    closes: list[Any],
    tz: str = "America/New_York",
    currency: str = "USD",
) -> dict[str, Any]:
    meta: dict[str, Any] = {"currency": currency, "exchangeTimezoneName": tz}
    return {
        "chart": {
            "result": [
                {
                    "meta": meta,
                    "timestamp": timestamps,
                    "indicators": {"quote": [{"close": closes}]},
                }
            ],
            "error": None,
        }
    }


def _utc(year: int, month: int, day: int, hour: int = 0) -> int:
    return int(dt.datetime(year, month, day, hour, tzinfo=dt.UTC).timestamp())


def _request(ticker: str = "UAL", ccy: str = "USD", instrument_id: int = 1) -> PriceRequest:
    return PriceRequest(instrument_id, ticker, ccy, AssetClass.SHARE)


def _provider(handler: Any) -> YahooProvider:
    return YahooProvider(client=httpx.Client(transport=httpx.MockTransport(handler)))


def _ok(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, content=(FIXTURES / "yahoo_ual.json").read_bytes())


# The fixture is a UAL-like week in New York: bars on Nov 19, 20, 23, 24, 25, 26 (Thanksgiving,
# null close) and 27 (half day), made-up prices.


def test_last_close_on_or_before_date() -> None:
    quote = _parse(_load("yahoo_ual.json"), dt.date(2026, 11, 24), "USD")
    assert quote == Quote(D("104.0"), "USD", dt.date(2026, 11, 24), PriceSource.YAHOO)


def test_weekend_uses_friday() -> None:
    quote = _parse(_load("yahoo_ual.json"), dt.date(2026, 11, 29), "USD")
    assert isinstance(quote, Quote)
    assert (quote.price, quote.price_date) == (D("105.5"), dt.date(2026, 11, 27))


def test_bars_after_the_date_are_ignored() -> None:
    quote = _parse(_load("yahoo_ual.json"), dt.date(2026, 11, 20), "USD")
    assert isinstance(quote, Quote)
    assert (quote.price, quote.price_date) == (D("102.5"), dt.date(2026, 11, 20))


def test_null_closes_skipped() -> None:
    # Thanksgiving: the bar exists but its close is null, so the day before is used.
    quote = _parse(_load("yahoo_ual.json"), dt.date(2026, 11, 26), "USD")
    assert isinstance(quote, Quote)
    assert (quote.price, quote.price_date) == (D("104.75"), dt.date(2026, 11, 25))


def test_timezone_uses_exchange_local_date() -> None:
    # 21:00 New York on Nov 24 is 02:00 UTC on Nov 25: still Nov 24 on the exchange.
    payload = _chart([_utc(2026, 11, 25, 2)], [D("50.5")])
    quote = _parse(payload, dt.date(2026, 11, 24), "USD")
    assert isinstance(quote, Quote)
    assert (quote.price, quote.price_date) == (D("50.5"), dt.date(2026, 11, 24))


def test_timezone_ahead_of_utc_can_push_a_bar_to_the_next_day() -> None:
    # 16:00 UTC on Nov 24 is already Nov 25 in Tokyo, so it is not on or before Nov 24.
    payload = _chart([_utc(2026, 11, 24, 16)], [D("50.5")], tz="Asia/Tokyo", currency="JPY")
    result = _parse(payload, dt.date(2026, 11, 24), "JPY")
    assert isinstance(result, PriceError)
    assert "2026-11-24" in result.message


def test_nothing_in_the_window_is_an_error() -> None:
    result = _parse(_load("yahoo_ual.json"), dt.date(2026, 12, 20), "USD")
    assert result == PriceError("no quote on or before 2026-12-20")


def test_window_edge_is_14_days() -> None:
    payload = _chart([_utc(2026, 11, 10, 15)], [D("10")])
    assert isinstance(_parse(payload, dt.date(2026, 11, 24), "USD"), Quote)
    assert isinstance(_parse(payload, dt.date(2026, 11, 25), "USD"), PriceError)


def test_unknown_ticker_is_error() -> None:
    result = _parse(_load("yahoo_unknown.json"), dt.date(2026, 11, 24), "USD")
    assert isinstance(result, PriceError)
    assert "No data found" in result.message


def test_currency_from_meta() -> None:
    # The instrument says GBP but Yahoo quotes London shares in pence ("GBp"): the quote
    # carries Yahoo's currency so the caller can see the mismatch; nothing is converted here.
    quote = _parse(_load("yahoo_pence.json"), dt.date(2026, 11, 24), "GBP")
    assert isinstance(quote, Quote)
    assert (quote.price, quote.ccy) == (D("72.5"), "GBp")


def test_missing_currency_is_error() -> None:
    payload = _load("yahoo_ual.json")
    del payload["chart"]["result"][0]["meta"]["currency"]
    assert isinstance(_parse(payload, dt.date(2026, 11, 24), "USD"), PriceError)


def test_missing_timezone_is_error() -> None:
    payload = _load("yahoo_ual.json")
    del payload["chart"]["result"][0]["meta"]["exchangeTimezoneName"]
    assert isinstance(_parse(payload, dt.date(2026, 11, 24), "USD"), PriceError)


def test_unknown_timezone_is_error() -> None:
    payload = _chart([_utc(2026, 11, 24, 15)], [D("1")], tz="Mars/Olympus")
    assert isinstance(_parse(payload, dt.date(2026, 11, 24), "USD"), PriceError)


def test_no_timestamps_is_error() -> None:
    # Yahoo omits `timestamp` when the range has no bars at all.
    payload = _load("yahoo_ual.json")
    del payload["chart"]["result"][0]["timestamp"]
    assert isinstance(_parse(payload, dt.date(2026, 11, 24), "USD"), PriceError)


def test_empty_result_is_error() -> None:
    payload = {"chart": {"result": [], "error": None}}
    assert isinstance(_parse(payload, dt.date(2026, 11, 24), "USD"), PriceError)


def test_garbage_payload_is_error() -> None:
    assert isinstance(_parse({"nope": 1}, dt.date(2026, 11, 24), "USD"), PriceError)


@pytest.mark.parametrize("bad", [D("0"), D("-1"), D("NaN"), D("Infinity")])
def test_non_positive_or_non_finite_close_is_skipped(bad: Decimal) -> None:
    payload = _chart([_utc(2026, 11, 23, 15), _utc(2026, 11, 24, 15)], [D("7.5"), bad])
    quote = _parse(payload, dt.date(2026, 11, 24), "USD")
    assert isinstance(quote, Quote)
    assert (quote.price, quote.price_date) == (D("7.5"), dt.date(2026, 11, 23))


def test_price_rounds_half_up_to_4_places() -> None:
    payload = _chart([_utc(2026, 11, 24, 15)], [D("123.45675")])
    quote = _parse(payload, dt.date(2026, 11, 24), "USD")
    assert isinstance(quote, Quote)
    assert quote.price == D("123.4568")


def test_float32_noise_is_rounded_away() -> None:
    payload = _chart([_utc(2026, 11, 24, 15)], [D("160.50999450683594")])
    quote = _parse(payload, dt.date(2026, 11, 24), "USD")
    assert isinstance(quote, Quote)
    assert quote.price == D("160.5100")


def test_unsorted_bars_still_pick_the_latest() -> None:
    payload = _chart([_utc(2026, 11, 24, 15), _utc(2026, 11, 23, 15)], [D("2"), D("1")])
    quote = _parse(payload, dt.date(2026, 11, 24), "USD")
    assert isinstance(quote, Quote)
    assert quote.price == D("2")


def test_parse_does_not_mutate_the_payload() -> None:
    payload = _load("yahoo_ual.json")
    before = copy.deepcopy(payload)
    _parse(payload, dt.date(2026, 11, 24), "USD")
    assert payload == before


# --- provider: HTTP behaviour ---


def test_fetch_requests_a_window_with_a_browser_user_agent() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return _ok(request)

    result = _provider(handler).fetch([_request()], dt.date(2026, 11, 24))
    assert isinstance(result[1], Quote)
    (request,) = seen
    assert request.url.path.endswith("/v8/finance/chart/UAL")
    assert request.url.params["interval"] == "1d"
    assert request.url.params["period1"] == str(_utc(2026, 11, 10))
    assert request.url.params["period2"] == str(_utc(2026, 11, 25))
    assert request.headers["user-agent"] == "Mozilla/5.0"


def test_fetch_parses_prices_as_decimal_not_float() -> None:
    # Through float this would round to 0.1235; parsed as Decimal it is 0.1234.
    body = json.dumps(_chart([_utc(2026, 11, 24, 15)], [1])).replace(
        '"close": [1]', '"close": [0.123449999999999999999]'
    )
    assert "0.123449999999999999999" in body

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=body.encode())

    quote = _provider(handler).fetch([_request()], dt.date(2026, 11, 24))[1]
    assert isinstance(quote, Quote)
    assert quote.price == D("0.1234")


def test_float_close_in_a_payload_is_rejected() -> None:
    payload = _chart([_utc(2026, 11, 24, 15)], [0.5])
    assert isinstance(_parse(payload, dt.date(2026, 11, 24), "USD"), PriceError)


def test_in_progress_bar_is_the_live_price() -> None:
    # The fixture's Nov 24 bar is still open: its close is the current price and it is used.
    quote = _parse(_load("yahoo_ual_live.json"), dt.date(2026, 11, 24), "USD")
    assert isinstance(quote, Quote)
    assert (quote.price, quote.price_date) == (D("98.5"), dt.date(2026, 11, 24))
    assert quote.source == PriceSource.YAHOO


def test_past_date_ignores_the_later_in_progress_bar() -> None:
    quote = _parse(_load("yahoo_ual_live.json"), dt.date(2026, 11, 23), "USD")
    assert isinstance(quote, Quote)
    assert (quote.price, quote.price_date) == (D("103.125"), dt.date(2026, 11, 23))


def test_future_date_uses_the_latest_bar() -> None:
    quote = _parse(_load("yahoo_ual_live.json"), dt.date(2026, 11, 30), "USD")
    assert isinstance(quote, Quote)
    assert quote.price_date == dt.date(2026, 11, 24)


def test_live_bar_with_null_close_falls_back_to_the_previous_close() -> None:
    payload = _load("yahoo_ual_live.json")
    payload["chart"]["result"][0]["indicators"]["quote"][0]["close"][1] = None
    quote = _parse(payload, dt.date(2026, 11, 24), "USD")
    assert isinstance(quote, Quote)
    assert (quote.price, quote.price_date) == (D("103.125"), dt.date(2026, 11, 23))


def test_fetch_uses_the_in_progress_bar() -> None:
    body = (FIXTURES / "yahoo_ual_live.json").read_bytes()
    provider = YahooProvider(
        client=httpx.Client(
            transport=httpx.MockTransport(lambda r: httpx.Response(200, content=body))
        )
    )
    quote = provider.fetch([_request()], dt.date(2026, 11, 24))[1]
    assert isinstance(quote, Quote)
    assert (quote.price, quote.price_date) == (D("98.5"), dt.date(2026, 11, 24))


def test_fetch_returns_one_entry_per_request() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/NOPE"):
            return httpx.Response(404, content=(FIXTURES / "yahoo_unknown.json").read_bytes())
        return _ok(request)

    requests = [_request("UAL", instrument_id=1), _request("NOPE", instrument_id=2)]
    result = _provider(handler).fetch(requests, dt.date(2026, 11, 24))
    assert set(result) == {1, 2}
    assert isinstance(result[1], Quote)
    assert isinstance(result[2], PriceError)
    assert "No data found" in result[2].message


def test_ticker_is_url_encoded() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return _ok(request)

    _provider(handler).fetch([_request("BRK/B?x=1")], dt.date(2026, 11, 24))
    assert seen[0].url.raw_path.split(b"?")[0].endswith(b"/BRK%2FB%3Fx%3D1")


def _by_host(**handlers: Any) -> Any:
    """Route on the host ("query1" / "query2") and record the hosts called."""
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        host = request.url.host.split(".")[0]
        calls.append(host)
        return handlers[host](request)

    handler.calls = calls  # type: ignore[attr-defined]
    return handler


def _status(code: int) -> Any:
    return lambda request: httpx.Response(code, text="no")


def _timeout(request: httpx.Request) -> httpx.Response:
    raise httpx.ConnectTimeout("slow", request=request)


def test_query1_429_falls_back_to_query2() -> None:
    handler = _by_host(query1=_status(429), query2=_ok)
    result = _provider(handler).fetch([_request()], dt.date(2026, 11, 24))
    assert isinstance(result[1], Quote)
    assert handler.calls == ["query1", "query2"]


def test_working_host_is_remembered_across_tickers() -> None:
    handler = _by_host(query1=_status(429), query2=_ok)
    requests = [_request("UAL", instrument_id=1), _request("AAPL", instrument_id=2)]
    result = _provider(handler).fetch(requests, dt.date(2026, 11, 24))
    assert all(isinstance(quote, Quote) for quote in result.values())
    assert handler.calls == ["query1", "query2", "query2"]


@pytest.mark.parametrize("failure", [_status(500), _status(503), _timeout])
def test_query1_5xx_or_timeout_falls_back_to_query2(failure: Any) -> None:
    handler = _by_host(query1=failure, query2=_ok)
    result = _provider(handler).fetch([_request()], dt.date(2026, 11, 24))
    assert isinstance(result[1], Quote)
    assert handler.calls == ["query1", "query2"]


def test_both_429_is_unavailable() -> None:
    handler = _by_host(query1=_status(429), query2=_status(429))
    requests = [_request(), _request("AAPL", instrument_id=2)]
    with pytest.raises(PriceProviderUnavailable, match="429"):
        _provider(handler).fetch(requests, dt.date(2026, 11, 24))
    assert handler.calls == ["query1", "query2"]  # one try per host, the rest not attempted


def test_429_mid_batch_keeps_what_was_priced() -> None:
    def query1(request: httpx.Request) -> httpx.Response:
        return _ok(request) if request.url.path.endswith("/UAL") else httpx.Response(429)

    handler = _by_host(query1=query1, query2=_status(429))
    requests = [_request("UAL", instrument_id=1), _request("AAPL", instrument_id=2)]
    requests.append(_request("MSFT", instrument_id=3))
    result = _provider(handler).fetch(requests, dt.date(2026, 11, 24))
    assert isinstance(result[1], Quote)
    assert result[2] == PriceError("rate limited")
    assert result[3] == PriceError("rate limited")
    assert handler.calls == ["query1", "query1", "query2"]  # MSFT is not even tried


def test_both_5xx_is_unavailable() -> None:
    handler = _by_host(query1=_status(503), query2=_status(502))
    with pytest.raises(PriceProviderUnavailable):
        _provider(handler).fetch([_request()], dt.date(2026, 11, 24))
    assert handler.calls == ["query1", "query2"]


def test_both_timeouts_is_unavailable() -> None:
    handler = _by_host(query1=_timeout, query2=_timeout)
    with pytest.raises(PriceProviderUnavailable):
        _provider(handler).fetch([_request()], dt.date(2026, 11, 24))
    assert handler.calls == ["query1", "query2"]


def test_unknown_ticker_404_does_not_fall_back() -> None:
    unknown = (FIXTURES / "yahoo_unknown.json").read_bytes()
    handler = _by_host(query1=lambda r: httpx.Response(404, content=unknown), query2=_ok)
    result = _provider(handler).fetch([_request("NOPE")], dt.date(2026, 11, 24))
    assert isinstance(result[1], PriceError)
    assert handler.calls == ["query1"]


def test_single_base_url_is_tried_once() -> None:
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(503)

    provider = YahooProvider(
        client=httpx.Client(transport=httpx.MockTransport(handler)),
        base_urls=("https://example.test/chart",),
    )
    with pytest.raises(PriceProviderUnavailable):
        provider.fetch([_request()], dt.date(2026, 11, 24))
    assert len(calls) == 1


def test_blocked_403_is_unavailable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, text="Forbidden")

    with pytest.raises(PriceProviderUnavailable):
        _provider(handler).fetch([_request()], dt.date(2026, 11, 24))


def test_non_json_answer_is_a_row_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="<html>oops</html>")

    result = _provider(handler).fetch([_request()], dt.date(2026, 11, 24))
    assert isinstance(result[1], PriceError)


def test_empty_request_list_makes_no_calls() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no call expected")

    assert _provider(handler).fetch([], dt.date(2026, 11, 24)) == {}
