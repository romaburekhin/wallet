"""CBR provider: parsing and error handling on a synthetic XML, no network."""

import datetime as dt
import os
import time
from decimal import Decimal

import httpx
import pytest

from app.providers.cbr import CbrProvider, CbrUnavailable, parse_rates

D = Decimal

# Shape of https://www.cbr.ru/scripts/XML_daily.asp (windows-1251, comma decimals, Cyrillic
# names). Synthetic numbers. RSD and JPY are quoted per 100 units, KRW has no VunitRate.
XML = (
    '<?xml version="1.0" encoding="windows-1251"?>'
    '<ValCurs Date="14.11.2026" name="Foreign Currency Market">'
    '<Valute ID="R01235"><NumCode>840</NumCode><CharCode>USD</CharCode><Nominal>1</Nominal>'
    "<Name>Доллар США</Name><Value>80,1234</Value><VunitRate>80,1234</VunitRate></Valute>"
    '<Valute ID="R01239"><NumCode>978</NumCode><CharCode>EUR</CharCode><Nominal>1</Nominal>'
    "<Name>Евро</Name><Value>92,5</Value><VunitRate>92,5</VunitRate></Valute>"
    '<Valute ID="R01805F"><NumCode>941</NumCode><CharCode>RSD</CharCode><Nominal>100</Nominal>'
    "<Name>Сербских динаров</Name><Value>78,9012</Value><VunitRate>0,789012</VunitRate></Valute>"
    '<Valute ID="R01820"><NumCode>392</NumCode><CharCode>JPY</CharCode><Nominal>100</Nominal>'
    "<Name>Японских иен</Name><Value>51,4</Value><VunitRate>0,514</VunitRate></Valute>"
    '<Valute ID="R01815"><NumCode>410</NumCode><CharCode>KRW</CharCode><Nominal>1000</Nominal>'
    "<Name>Вон</Name><Value>57,3333</Value></Valute>"
    "</ValCurs>"
).encode("windows-1251")

REQUESTED = dt.date(2026, 11, 14)
TODAY = dt.date(2026, 11, 15)  # a Sunday in Moscow


def _one(code: str, nominal: str, value: str, date: str = "14.11.2026") -> bytes:
    return (
        f'<ValCurs Date="{date}"><Valute><CharCode>{code}</CharCode><Nominal>{nominal}</Nominal>'
        f"<Value>{value}</Value></Valute></ValCurs>"
    ).encode()


def test_parse_uses_vunit_rate_when_present() -> None:
    assert parse_rates(XML, REQUESTED, ["USD", "EUR", "RSD", "JPY"]).rates == {
        "USD": D("80.12340000"),
        "EUR": D("92.50000000"),
        "RSD": D("0.78901200"),
        "JPY": D("0.51400000"),
    }


def test_parse_falls_back_to_value_over_nominal() -> None:
    assert parse_rates(XML, REQUESTED, ["KRW"]).rates == {"KRW": D("0.05733330")}


def test_value_over_nominal_rounds_half_up_to_eight_places() -> None:
    three = parse_rates(_one("XXX", "3", "1,00000001"), REQUESTED, ["XXX"])
    assert three.rates == {"XXX": D("0.33333334")}
    # 0.00000001 / 2 = 0.000000005 is a tie: half up gives 0.00000001
    tie = parse_rates(_one("XXX", "2", "0,00000001"), REQUESTED, ["XXX"])
    assert tie.rates == {"XXX": D("0.00000001")}


def test_parse_results_are_decimals() -> None:
    assert all(isinstance(v, Decimal) for v in parse_rates(XML, REQUESTED, ["USD"]).rates.values())


def test_missing_currency_is_reported_with_partial_rates() -> None:
    quote = parse_rates(XML, REQUESTED, ["USD", "CNY", "AAA"])
    assert quote.rates == {"USD": D("80.12340000")}
    assert quote.missing == ["AAA", "CNY"]
    assert quote.published == REQUESTED


def test_weekend_request_accepts_the_earlier_published_date() -> None:
    quote = parse_rates(XML, dt.date(2026, 11, 15), ["USD"])  # Sunday, rates set on the 14th
    assert quote.published == dt.date(2026, 11, 14)


def test_answer_dated_after_the_request_is_rejected() -> None:
    with pytest.raises(CbrUnavailable, match="after the requested"):
        parse_rates(XML, dt.date(2026, 11, 13), ["USD"])


@pytest.mark.parametrize("date", ["", "garbage", "2026-11-14"])
def test_answer_without_a_valid_date_is_rejected(date: str) -> None:
    with pytest.raises(CbrUnavailable):
        parse_rates(_one("USD", "1", "80", date=date), REQUESTED, ["USD"])


def test_malformed_xml_is_unavailable() -> None:
    with pytest.raises(CbrUnavailable):
        parse_rates(b"<html>maintenance</html", REQUESTED, ["USD"])


@pytest.mark.parametrize(
    "value", ["n/a", "0", "-1,5", "NaN", "1000000000000", "99999999999999999999999999999"]
)
def test_bad_number_is_unavailable(value: str) -> None:
    with pytest.raises(CbrUnavailable):
        parse_rates(_one("USD", "1", value), REQUESTED, ["USD"])


def test_zero_nominal_is_unavailable() -> None:
    with pytest.raises(CbrUnavailable):
        parse_rates(_one("USD", "0", "5"), REQUESTED, ["USD"])


def _provider(transport: httpx.MockTransport, deadline: float = 8.0) -> CbrProvider:
    return CbrProvider(
        client=httpx.Client(transport=transport), today=lambda: TODAY, deadline=deadline
    )


def test_provider_requests_the_date_in_cbr_format() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, content=XML)

    quote = _provider(httpx.MockTransport(handler)).fetch_rates(REQUESTED, ["USD"])
    assert quote.rates == {"USD": D("80.12340000")}
    assert seen[0].url.params["date_req"] == "14/11/2026"
    assert seen[0].url.host == "www.cbr.ru"


def test_a_date_later_than_tomorrow_in_moscow_is_refused_without_a_request() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, content=XML)

    provider = _provider(httpx.MockTransport(handler))
    provider.fetch_rates(dt.date(2026, 11, 16), ["USD"])  # tomorrow is allowed
    with pytest.raises(CbrUnavailable, match="hasn't published rates for 2026-11-17 yet"):
        provider.fetch_rates(dt.date(2026, 11, 17), ["USD"])
    assert len(seen) == 1


def test_a_stuck_request_hits_the_overall_deadline() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        time.sleep(1)
        return httpx.Response(200, content=XML)

    provider = _provider(httpx.MockTransport(handler), deadline=0.05)
    with pytest.raises(CbrUnavailable, match="timed out"):
        provider.fetch_rates(REQUESTED, ["USD"])


def test_network_failure_is_unavailable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("boom")

    with pytest.raises(CbrUnavailable):
        _provider(httpx.MockTransport(handler)).fetch_rates(REQUESTED, ["USD"])


def test_http_error_status_is_unavailable() -> None:
    transport = httpx.MockTransport(lambda request: httpx.Response(503))
    with pytest.raises(CbrUnavailable):
        _provider(transport).fetch_rates(REQUESTED, ["USD"])


@pytest.mark.skipif(os.environ.get("WALLET_LIVE_CBR") != "1", reason="set WALLET_LIVE_CBR=1")
def test_live_cbr() -> None:
    quote = CbrProvider().fetch_rates(dt.date.today(), ["USD", "EUR"])
    assert quote.missing == []
    assert all(rate > 0 for rate in quote.rates.values())
