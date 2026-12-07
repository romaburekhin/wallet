"""CoinGecko provider: recorded-shape fixtures and httpx.MockTransport, no network."""

import datetime as dt
import json
from collections.abc import Callable
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.providers.coingecko import CoinGeckoProvider, list_coin_ids, parse_history
from app.providers.prices import PriceError, PriceProviderUnavailable, PriceRequest, Quote
from app.schemas.enums import AssetClass, PriceSource

D = Decimal
FIXTURES = Path(__file__).parent / "fixtures" / "prices"
DATE = dt.date(2026, 11, 19)
TODAY = dt.date(2026, 11, 20)

Handler = Callable[[httpx.Request], httpx.Response]


def _fixture(name: str) -> str:
    return (FIXTURES / name).read_text()


def _payload(name: str) -> dict[str, Any]:
    return json.loads(_fixture(name), parse_float=Decimal)


def _req(instrument_id: int, coin: str, ccy: str = "USD") -> PriceRequest:
    return PriceRequest(instrument_id, coin, ccy, AssetClass.CRYPTO)


def _text(status: int, body: str, **headers: str) -> httpx.Response:
    all_headers = {"content-type": "application/json", **headers}
    return httpx.Response(status, text=body, headers=all_headers)


def _provider(
    handler: Handler, sleeps: list[float] | None = None, pause_s: float = 0
) -> CoinGeckoProvider:
    client = httpx.Client(transport=httpx.MockTransport(handler))
    return CoinGeckoProvider(
        client=client,
        pause_s=pause_s,
        today=lambda: TODAY,
        sleep=(sleeps.append if sleeps is not None else lambda _s: None),
    )


def _tiny(_request: httpx.Request) -> httpx.Response:
    return _text(200, _fixture("coingecko_history_tiny.json"))


def test_price_in_usd_from_history() -> None:
    quote = parse_history(_payload("coingecko_history_bitcoin.json"), DATE, "USD")
    assert quote == Quote(D("61234.56789012345"), "USD", DATE, PriceSource.COINGECKO)
    eur = parse_history(_payload("coingecko_history_bitcoin.json"), DATE, "EUR")
    assert isinstance(eur, Quote)
    assert eur.price == D("51234.5678901234") and eur.ccy == "EUR"


def test_price_parsed_without_float() -> None:
    quote = parse_history(_payload("coingecko_history_tiny.json"), DATE, "USD")
    assert isinstance(quote, Quote)
    assert quote.price == D("0.000123456789")
    assert str(quote.price) == "0.000123456789"


def test_float_in_payload_is_rejected() -> None:
    result = parse_history({"market_data": {"current_price": {"usd": 0.1}}}, DATE, "USD")
    assert isinstance(result, PriceError)


def test_fetch_parses_response_text_exactly() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return _tiny(request)

    result = _provider(handler).fetch([_req(1, "tinycoin")], DATE)
    quote = result[1]
    assert isinstance(quote, Quote) and str(quote.price) == "0.000123456789"
    assert quote.price_date == DATE and quote.source is PriceSource.COINGECKO
    assert seen[0].url.path == "/api/v3/coins/tinycoin/history"
    assert seen[0].url.params["date"] == "19-11-2026"
    assert seen[0].url.params["localization"] == "false"


def test_ccy_is_matched_case_insensitively() -> None:
    result = _provider(lambda r: _text(200, _fixture("coingecko_history_bitcoin.json"))).fetch(
        [_req(1, "bitcoin", "RUB")], DATE
    )
    quote = result[1]
    assert isinstance(quote, Quote)
    assert quote.price == D("4876543.210987") and quote.ccy == "RUB"


def test_missing_market_data_is_error() -> None:
    result = parse_history(_payload("coingecko_history_no_data.json"), DATE, "USD")
    assert isinstance(result, PriceError)
    assert "no price data" in result.message


def test_missing_currency_is_error() -> None:
    result = parse_history(_payload("coingecko_history_tiny.json"), DATE, "GBP")
    assert isinstance(result, PriceError)
    assert "GBP" in result.message


@pytest.mark.parametrize("bad", ["0", "-1", "null", '"abc"'])
def test_unusable_price_is_error(bad: str) -> None:
    payload = json.loads(f'{{"market_data":{{"current_price":{{"usd":{bad}}}}}}}', parse_float=D)
    assert isinstance(parse_history(payload, DATE, "USD"), PriceError)


def test_unknown_coin_is_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if "no-such-coin" in request.url.path:
            return _text(404, _fixture("coingecko_not_found.json"))
        return _tiny(request)

    result = _provider(handler).fetch([_req(1, "no-such-coin"), _req(2, "tinycoin")], DATE)
    assert isinstance(result[1], PriceError) and "no-such-coin" in result[1].message
    assert isinstance(result[2], Quote)


def test_date_beyond_free_history_window_is_error() -> None:
    result = _provider(lambda r: _text(401, _fixture("coingecko_too_old.json"))).fetch(
        [_req(1, "bitcoin")], DATE
    )
    assert isinstance(result[1], PriceError) and "365 days" in result[1].message


def test_429_retry_then_success() -> None:
    calls: list[str] = []
    sleeps: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if len(calls) == 1:
            return _text(429, "{}")
        return _tiny(request)

    result = _provider(handler, sleeps).fetch([_req(1, "tinycoin")], DATE)
    assert isinstance(result[1], Quote)
    assert len(calls) == 2 and len(sleeps) == 1


def test_429_retry_then_error_for_rest() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if "bitcoin" in request.url.path:
            return _text(200, _fixture("coingecko_history_bitcoin.json"))
        return _text(429, "{}")

    requests = [_req(1, "bitcoin"), _req(2, "ethereum"), _req(3, "tinycoin"), _req(4, "x")]
    result = _provider(handler).fetch(requests, DATE)
    assert isinstance(result[1], Quote)
    for instrument_id in (2, 3, 4):
        assert result[instrument_id] == PriceError("rate limited")
    # bitcoin once, ethereum twice (first try + one retry), then no more requests
    assert len(calls) == 3


def test_retry_after_header_sets_the_wait() -> None:
    sleeps: list[float] = []
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) == 1:
            return _text(429, "{}", **{"retry-after": "12"})
        return _tiny(request)

    _provider(handler, sleeps).fetch([_req(1, "tinycoin")], DATE)
    assert sleeps == [12.0]


def test_future_date_is_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no request for a future date")

    two_days = TODAY + dt.timedelta(days=2)
    result = _provider(handler).fetch([_req(1, "bitcoin"), _req(2, "ethereum")], two_days)
    assert set(result) == {1, 2}
    assert all(isinstance(r, PriceError) and "future" in r.message for r in result.values())


def _simple(_request: httpx.Request) -> httpx.Response:
    return _text(200, _fixture("coingecko_simple_price.json"))


def test_today_uses_one_batch_request_for_all_coins() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return _simple(request)

    sleeps: list[float] = []
    requests = [_req(1, "bitcoin"), _req(2, "ethereum"), _req(3, "terra-luna")]
    result = _provider(handler, sleeps, pause_s=2.5).fetch(requests, TODAY)
    assert len(seen) == 1 and sleeps == []
    assert seen[0].url.path == "/api/v3/simple/price"
    assert seen[0].url.params["ids"] == "bitcoin,ethereum,terra-luna"
    assert seen[0].url.params["vs_currencies"] == "usd"
    assert seen[0].url.params["precision"] == "full"
    assert result[1] == Quote(D("61234.56789012345"), "USD", TODAY, PriceSource.COINGECKO)
    assert result[2] == Quote(D("1624.84939938635"), "USD", TODAY, PriceSource.COINGECKO)
    luna = result[3]
    assert isinstance(luna, Quote) and luna.price == D("4.185093458623563e-05")
    assert luna.price_date == TODAY


def test_batch_missing_coin_is_error() -> None:
    result = _provider(_simple).fetch([_req(1, "bitcoin"), _req(2, "no-such-coin")], TODAY)
    assert isinstance(result[1], Quote)
    assert isinstance(result[2], PriceError) and "no-such-coin" in result[2].message


def test_batch_multiple_currencies_deduplicated() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return _simple(request)

    requests = [_req(1, "bitcoin", "USD"), _req(2, "bitcoin", "EUR"), _req(3, "ethereum", "USD")]
    result = _provider(handler).fetch(requests, TODAY)
    assert len(seen) == 1
    assert seen[0].url.params["ids"] == "bitcoin,ethereum"
    assert seen[0].url.params["vs_currencies"] == "eur,usd"
    eur = result[2]
    assert isinstance(eur, Quote) and eur.price == D("51234.5678901234") and eur.ccy == "EUR"
    assert isinstance(result[1], Quote) and result[1].price == D("61234.56789012345")
    assert isinstance(result[3], Quote)


def test_batch_missing_currency_is_error_for_that_coin() -> None:
    result = _provider(_simple).fetch([_req(1, "tinycoin", "EUR"), _req(2, "tinycoin")], TODAY)
    assert isinstance(result[1], PriceError) and "EUR" in result[1].message
    assert isinstance(result[2], Quote)


def test_batch_ids_are_url_encoded() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return _text(200, "{}")

    _provider(handler).fetch([_req(1, "a/b c"), _req(2, "d")], TODAY)
    assert seen[0].url.params["ids"] == "a/b c,d"
    assert b"ids=a%2Fb%20c,d&" in seen[0].url.raw_path


def test_batch_price_stays_exact_decimal() -> None:
    result = _provider(_simple).fetch([_req(1, "tinycoin")], TODAY)
    quote = result[1]
    assert isinstance(quote, Quote) and str(quote.price) == "0.000123456789"


def test_past_date_still_uses_history_per_coin() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return _tiny(request)

    _provider(handler).fetch([_req(1, "a"), _req(2, "b")], DATE)
    assert [r.url.path for r in seen] == [
        "/api/v3/coins/a/history",
        "/api/v3/coins/b/history",
    ]


def test_batch_429_retry_then_success() -> None:
    calls: list[int] = []
    sleeps: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) == 1:
            return _text(429, "{}")
        return _simple(request)

    result = _provider(handler, sleeps).fetch([_req(1, "bitcoin")], TODAY)
    assert isinstance(result[1], Quote) and len(calls) == 2 and len(sleeps) == 1


def test_batch_429_twice_is_error_for_all() -> None:
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        return _text(429, "{}")

    result = _provider(handler).fetch([_req(1, "bitcoin"), _req(2, "ethereum")], TODAY)
    assert result == {1: PriceError("rate limited"), 2: PriceError("rate limited")}
    assert len(calls) == 2


def test_batch_server_error_is_unavailable() -> None:
    with pytest.raises(PriceProviderUnavailable):
        _provider(lambda r: _text(503, "down")).fetch([_req(1, "bitcoin")], TODAY)


def test_pause_between_requests_not_before_first() -> None:
    sleeps: list[float] = []
    provider = _provider(_tiny, sleeps, pause_s=2.5)
    provider.fetch([_req(1, "a"), _req(2, "b"), _req(3, "c")], DATE)
    assert sleeps == [2.5, 2.5]


def test_server_error_retried_once_then_unavailable() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        return _text(503, "down")

    with pytest.raises(PriceProviderUnavailable):
        _provider(handler).fetch([_req(1, "bitcoin"), _req(2, "ethereum")], DATE)
    assert len(calls) == 2


def test_timeout_is_unavailable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("slow", request=request)

    with pytest.raises(PriceProviderUnavailable):
        _provider(handler).fetch([_req(1, "bitcoin")], DATE)


def test_invalid_json_is_error_for_that_coin() -> None:
    result = _provider(lambda r: _text(200, "<html>oops</html>")).fetch([_req(1, "bitcoin")], DATE)
    assert isinstance(result[1], PriceError)


def test_list_coin_ids() -> None:
    client = httpx.Client(
        transport=httpx.MockTransport(lambda r: _text(200, _fixture("coingecko_coins_list.json")))
    )
    assert list_coin_ids(client) == {"bitcoin", "ethereum", "terra-luna", "tinycoin"}


def test_list_coin_ids_failure_is_unavailable() -> None:
    client = httpx.Client(transport=httpx.MockTransport(lambda r: _text(500, "x")))
    with pytest.raises(PriceProviderUnavailable):
        list_coin_ids(client)


def test_one_day_ahead_is_clamped_to_utc_today() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return _simple(request)

    result = _provider(handler).fetch([_req(1, "tinycoin")], TODAY + dt.timedelta(days=1))
    quote = result[1]
    assert isinstance(quote, Quote) and quote.price_date == TODAY
    assert seen[0].url.path == "/api/v3/simple/price"


def test_coin_id_is_url_encoded() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return _tiny(request)

    _provider(handler).fetch([_req(1, "a/b c?x")], DATE)
    assert seen[0].url.raw_path.startswith(b"/api/v3/coins/a%2Fb%20c%3Fx/history?")
