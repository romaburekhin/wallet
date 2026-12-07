"""MOEX ISS provider: parsing and board choice on recorded response shapes, no network.

The fixtures under tests/fixtures/prices/moex_*.json keep the real column layout of
https://iss.moex.com/iss (securities/{secid}.json `boards`, history/.../securities/{secid}.json,
engines/.../securities/{secid}.json `securities`) with made-up numbers.
"""

import datetime as dt
import json
import os
import threading
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.providers.moex import MoexProvider, find_security, parse_history, parse_today_candle
from app.providers.prices import PriceError, PriceProviderUnavailable, PriceRequest, Quote
from app.schemas.enums import AssetClass, PriceSource

D = Decimal
FIXTURES = Path(__file__).parent / "fixtures" / "prices"
SAT = dt.date(2026, 11, 14)  # a Saturday; the last trading day before it is Friday 13th
FRI = dt.date(2026, 11, 13)


def load(name: str) -> dict[str, Any]:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"), parse_float=Decimal)


def raw(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


# --- parse_history -------------------------------------------------------------------------


def test_share_last_close_on_or_before_date() -> None:
    quote = parse_history(load("moex_history_share.json"), SAT, "RUB", AssetClass.SHARE)
    assert quote == Quote(
        price=D("120.55000000"), ccy="RUB", price_date=FRI, source=PriceSource.MOEX
    )
    assert isinstance(quote, Quote) and isinstance(quote.price, Decimal)


def test_rows_after_the_requested_date_are_ignored() -> None:
    quote = parse_history(load("moex_history_share.json"), dt.date(2026, 11, 11), "RUB", "share")
    assert isinstance(quote, Quote)
    assert (quote.price, quote.price_date) == (D("111.30000000"), dt.date(2026, 11, 11))


def test_close_is_the_fallback_when_legal_close_is_missing() -> None:
    quote = parse_history(load("moex_history_share_close_only.json"), SAT, "RUB", "share")
    assert isinstance(quote, Quote) and quote.price == D("120.70000000")


def test_sur_maps_to_rub() -> None:
    # the rows say CURRENCYID "SUR"
    quote = parse_history(load("moex_history_share.json"), SAT, "RUB", AssetClass.SHARE)
    assert isinstance(quote, Quote) and quote.ccy == "RUB"


def test_foreign_currency_board_keeps_its_currency() -> None:
    quote = parse_history(load("moex_history_etf_usd.json"), SAT, "USD", AssetClass.FUND)
    assert isinstance(quote, Quote)
    assert (quote.price, quote.ccy) == (D("0.09050000"), "USD")


def test_nothing_in_window_is_error() -> None:
    result = parse_history(load("moex_history_empty.json"), SAT, "RUB", AssetClass.SHARE)
    assert isinstance(result, PriceError)
    assert "2026-11-14" in result.message


def test_rows_older_than_the_window_are_error() -> None:
    # the newest row is 2026-11-13; 15 days later it is outside the 14-day window
    result = parse_history(load("moex_history_share.json"), dt.date(2026, 11, 28), "RUB", "share")
    assert isinstance(result, PriceError)
    # exactly 14 days back is still inside
    inside = parse_history(load("moex_history_share.json"), dt.date(2026, 11, 27), "RUB", "share")
    assert isinstance(inside, Quote)


def test_rows_without_any_price_are_error() -> None:
    result = parse_history(load("moex_history_share_unpriced.json"), SAT, "RUB", "share")
    assert isinstance(result, PriceError)


def test_bond_price_from_percent_of_face() -> None:
    quote = parse_history(load("moex_history_bond.json"), SAT, "RUB", AssetClass.BOND)
    assert quote == Quote(
        price=D("985.00000000"),  # 98.5 % of 1000
        ccy="RUB",
        price_date=FRI,
        source=PriceSource.MOEX,
        face_value=D("1000"),
    )


def test_amortized_bond_uses_current_facevalue() -> None:
    quote = parse_history(load("moex_history_bond_amortized.json"), SAT, "RUB", AssetClass.BOND)
    assert isinstance(quote, Quote)
    assert quote.price == D("492.50000000")  # 98.5 % of 500, not of 1000
    assert quote.face_value == D("500")
    assert not quote.at_face_value


def test_bond_price_rounds_half_up_to_eight_places_without_float() -> None:
    quote = parse_history(load("moex_history_bond_rounding.json"), SAT, "RUB", AssetClass.BOND)
    # 98.123456789 % of 333 = 326.75111110737
    assert isinstance(quote, Quote) and quote.price == D("326.75111111")


def test_bond_currency_comes_from_the_face_unit() -> None:
    quote = parse_history(load("moex_history_bond_usd_face.json"), SAT, "USD", AssetClass.BOND)
    assert isinstance(quote, Quote)
    assert (quote.price, quote.ccy) == (D("1005.00000000"), "USD")


def test_bond_without_trades_falls_back_to_face() -> None:
    payload = load("moex_history_bond_empty.json") | load("moex_securities_bond.json")
    quote = parse_history(payload, SAT, "RUB", AssetClass.BOND)
    assert quote == Quote(
        price=D("700"),
        ccy="RUB",  # FACEUNIT "SUR"
        price_date=SAT,
        source=PriceSource.MOEX,
        face_value=D("700"),
        at_face_value=True,
    )


def test_bond_without_trades_and_without_face_is_error() -> None:
    payload = load("moex_history_bond_empty.json") | load("moex_securities_bond_no_face.json")
    assert isinstance(parse_history(payload, SAT, "RUB", AssetClass.BOND), PriceError)
    # no securities block at all
    assert isinstance(
        parse_history(load("moex_history_bond_empty.json"), SAT, "RUB", AssetClass.BOND),
        PriceError,
    )


@pytest.mark.parametrize(
    "name", ["moex_history_bond_no_face.json", "moex_history_bond_zero_face.json"]
)
def test_missing_or_zero_facevalue_is_error(name: str) -> None:
    result = parse_history(load(name), SAT, "RUB", AssetClass.BOND)
    assert isinstance(result, PriceError)
    assert "FACEVALUE" in result.message


def test_zero_facevalue_in_the_securities_block_is_error() -> None:
    securities = load("moex_securities_bond.json")
    securities["securities"]["data"][0][1] = D("0")
    payload = load("moex_history_bond_empty.json") | securities
    assert isinstance(parse_history(payload, SAT, "RUB", AssetClass.BOND), PriceError)


# --- provider ------------------------------------------------------------------------------


class Moex:
    """A fake MOEX ISS: serves fixtures by URL path and records every request."""

    def __init__(
        self,
        boards: dict[str, str],
        history: dict[str, str],
        securities: str | None = None,
        candles: dict[str, str] | None = None,
    ):
        self.boards = boards  # secid -> fixture
        self.history = history  # board id -> fixture
        self.securities = securities
        self.candles = candles  # board id -> fixture; None: no such request expected
        self.paths: list[str] = []
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        self.paths.append(path)
        parts = path.removesuffix(".json").split("/")
        secid = parts[-1]
        if path.startswith("/iss/history/"):
            board = parts[parts.index("boards") + 1]
            return httpx.Response(200, content=raw(self.history[board]))
        if path.startswith("/iss/engines/"):
            if path.endswith("/candles.json"):
                assert self.candles is not None, f"unexpected request {path}"
                board = parts[parts.index("boards") + 1]
                return httpx.Response(200, content=raw(self.candles[board]))
            assert self.securities is not None, f"unexpected request {path}"
            return httpx.Response(200, content=raw(self.securities))
        assert path.startswith("/iss/securities/"), path
        return httpx.Response(200, content=raw(self.boards[secid]))


TODAY = dt.date(2026, 11, 23)  # the fixed "today" of every provider test (SAT is in the past)


def provider_for(handler: Any, max_workers: int = 6) -> MoexProvider:
    return MoexProvider(
        client=httpx.Client(transport=httpx.MockTransport(handler)),
        max_workers=max_workers,
        today=lambda: TODAY,
    )


def request(
    secid: str = "GAZP",
    ccy: str = "RUB",
    asset_class: AssetClass = AssetClass.SHARE,
    instrument_id: int = 1,
) -> PriceRequest:
    return PriceRequest(
        instrument_id=instrument_id, external_id=secid, ccy=ccy, asset_class=asset_class
    )


def test_fetch_share_asks_the_primary_board_history_for_the_window() -> None:
    moex = Moex({"GAZP": "moex_boards_share.json"}, {"TQBR": "moex_history_share.json"})
    result = provider_for(moex).fetch([request()], SAT)
    assert result == {
        1: Quote(price=D("120.55000000"), ccy="RUB", price_date=FRI, source=PriceSource.MOEX)
    }
    history = moex.requests[-1]
    assert history.url.path == (
        "/iss/history/engines/stock/markets/shares/boards/TQBR/securities/GAZP.json"
    )
    assert history.url.params["from"] == "2026-10-31"  # date - WINDOW_DAYS
    assert history.url.params["till"] == "2026-11-14"
    assert history.url.host == "iss.moex.com"


def test_repo_ccp_and_odd_lot_boards_are_never_used() -> None:
    moex = Moex({"GAZP": "moex_boards_share.json"}, {"TQBR": "moex_history_share.json"})
    provider_for(moex).fetch([request()], SAT)
    assert not any(p for p in moex.paths if "/SMAL/" in p or "/RPEU/" in p or "/EQRD/" in p)


def test_board_chosen_by_currency() -> None:
    # TSPX: the primary board trades in USD, another board in RUB
    moex = Moex(
        {"TSPX": "moex_boards_etf.json"},
        {"TQTD": "moex_history_etf_usd.json", "TQTF": "moex_history_etf_rub.json"},
    )
    provider = provider_for(moex)
    rub = provider.fetch([request("TSPX", "RUB", AssetClass.FUND)], SAT)[1]
    assert rub == Quote(price=D("7.25000000"), ccy="RUB", price_date=FRI, source=PriceSource.MOEX)
    assert "/boards/TQTF/" in moex.paths[-1]
    usd = provider.fetch([request("TSPX", "USD", AssetClass.FUND)], SAT)[1]
    assert isinstance(usd, Quote) and (usd.price, usd.ccy) == (D("0.09050000"), "USD")
    assert "/boards/TQTD/" in moex.paths[-1]


def test_primary_board_is_used_when_no_board_matches_the_currency() -> None:
    moex = Moex({"TSPX": "moex_boards_etf_usd_only.json"}, {"TQTD": "moex_history_etf_usd.json"})
    result = provider_for(moex).fetch([request("TSPX", "RUB", AssetClass.FUND)], SAT)[1]
    # the quote stays in USD: converting is the core's job, the provider never relabels it
    assert isinstance(result, Quote) and result.ccy == "USD"


def test_bond_through_the_provider() -> None:
    moex = Moex({"RU000A0JQAM6": "moex_boards_bond.json"}, {"TQCB": "moex_history_bond.json"})
    result = provider_for(moex).fetch([request("RU000A0JQAM6", "RUB", AssetClass.BOND)], SAT)[1]
    assert isinstance(result, Quote)
    assert (result.price, result.face_value) == (D("985.00000000"), D("1000"))
    assert "/markets/bonds/boards/TQCB/" in moex.paths[-1]


def test_bond_without_trades_asks_the_face_value_and_falls_back() -> None:
    moex = Moex(
        {"RU000A0JQAM6": "moex_boards_bond.json"},
        {"TQCB": "moex_history_bond_empty.json"},
        securities="moex_securities_bond.json",
    )
    result = provider_for(moex).fetch([request("RU000A0JQAM6", "RUB", AssetClass.BOND)], SAT)[1]
    assert isinstance(result, Quote)
    assert (result.price, result.at_face_value, result.face_value) == (D("700"), True, D("700"))
    assert (
        moex.paths[-1]
        == "/iss/engines/stock/markets/bonds/boards/TQCB/securities/RU000A0JQAM6.json"
    )


def test_unknown_secid_is_an_error_for_that_instrument_only() -> None:
    moex = Moex(
        {"GAZP": "moex_boards_share.json", "NOPE123": "moex_boards_unknown.json"},
        {"TQBR": "moex_history_share.json"},
    )
    result = provider_for(moex).fetch(
        [request("NOPE123", instrument_id=7), request("GAZP", instrument_id=8)], SAT
    )
    assert set(result) == {7, 8}
    assert isinstance(result[7], PriceError) and "NOPE123" in result[7].message
    assert isinstance(result[8], Quote)


def test_no_quote_in_window_is_an_error_entry() -> None:
    moex = Moex({"GAZP": "moex_boards_share.json"}, {"TQBR": "moex_history_empty.json"})
    result = provider_for(moex).fetch([request()], SAT)[1]
    assert isinstance(result, PriceError)


def test_every_request_gets_an_entry_and_nothing_is_a_float() -> None:
    moex = Moex(
        {"GAZP": "moex_boards_share.json", "RU000A0JQAM6": "moex_boards_bond.json"},
        {"TQBR": "moex_history_share.json", "TQCB": "moex_history_bond.json"},
    )
    result = provider_for(moex).fetch(
        [request(instrument_id=1), request("RU000A0JQAM6", "RUB", AssetClass.BOND, 2)], SAT
    )
    assert set(result) == {1, 2}
    for quote in result.values():
        assert isinstance(quote, Quote) and isinstance(quote.price, Decimal)


def test_usd_bond_takes_the_real_price_from_the_primary_board_not_face() -> None:
    # the USD board matches the instrument but has no trades; the primary RUB board has one
    moex = Moex(
        {"RU000A0JQAM6": "moex_boards_bond_usd.json"},
        {"TQCB": "moex_history_bond_usd_face.json", "TQOD": "moex_history_bond_empty.json"},
        securities="moex_securities_bond.json",
    )
    result = provider_for(moex).fetch([request("RU000A0JQAM6", "USD", AssetClass.BOND)], SAT)[1]
    assert isinstance(result, Quote)
    assert (result.price, result.ccy, result.at_face_value) == (D("1005.00000000"), "USD", False)
    assert not any(path.startswith("/iss/engines/") for path in moex.paths)


def test_bond_face_value_only_after_every_board_came_up_empty() -> None:
    moex = Moex(
        {"RU000A0JQAM6": "moex_boards_bond_usd.json"},
        {"TQCB": "moex_history_bond_empty.json", "TQOD": "moex_history_bond_empty.json"},
        securities="moex_securities_bond.json",
    )
    result = provider_for(moex).fetch([request("RU000A0JQAM6", "USD", AssetClass.BOND)], SAT)[1]
    assert isinstance(result, Quote) and result.at_face_value
    history = [p for p in moex.paths if p.startswith("/iss/history/")]
    assert "/boards/TQCB/" in history[0] and "/boards/TQOD/" in history[1]


def test_main_board_beats_a_side_board_listed_before_it() -> None:
    moex = Moex(
        {"TSPX": "moex_boards_etf_side_first.json"},
        {"TQTD": "moex_history_etf_usd.json", "TQTF": "moex_history_etf_rub.json"},
    )
    result = provider_for(moex).fetch([request("TSPX", "RUB", AssetClass.FUND)], SAT)[1]
    assert isinstance(result, Quote) and result.price == D("7.25000000")
    assert not any("/SMAL/" in path for path in moex.paths)


def test_float_parsing_would_change_the_price() -> None:
    # 0.123456784999999999999 as a float is 0.123456785, which rounds up: only an exact
    # Decimal parse gives ...78
    body = (
        b'{"history":{"columns":["TRADEDATE","LEGALCLOSEPRICE","CURRENCYID"],'
        b'"data":[["2026-11-13",0.123456784999999999999,"SUR"]]}}'
    )
    moex = Moex({"GAZP": "moex_boards_share.json"}, {})

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path.startswith("/iss/history/"):
            return httpx.Response(200, content=body)
        return moex(req)

    result = provider_for(handler).fetch([request()], SAT)[1]
    assert isinstance(result, Quote) and result.price == D("0.12345678")


def test_a_float_in_the_payload_is_rejected_not_converted() -> None:
    payload = json.loads(raw("moex_history_share.json"))  # no parse_float: floats
    assert isinstance(parse_history(payload, SAT, "RUB", AssetClass.SHARE), PriceError)


def test_secid_is_url_encoded_in_every_path() -> None:
    seen: list[bytes] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req.url.raw_path)
        return httpx.Response(200, content=raw("moex_boards_unknown.json"))

    result = provider_for(handler).fetch([request("A/B?x#y")], SAT)[1]
    assert isinstance(result, PriceError)
    assert seen[0].startswith(b"/iss/securities/A%2FB%3Fx%23y.json")


# --- concurrency ---------------------------------------------------------------------------


def _mixed() -> tuple[Moex, list[PriceRequest]]:
    moex = Moex(
        {
            "GAZP": "moex_boards_share.json",
            "RU000A0JQAM6": "moex_boards_bond.json",
            "TSPX": "moex_boards_etf.json",
            "NOPE123": "moex_boards_unknown.json",
        },
        {
            "TQBR": "moex_history_share.json",
            "TQCB": "moex_history_bond.json",
            "TQTD": "moex_history_etf_usd.json",
            "TQTF": "moex_history_etf_rub.json",
        },
    )
    requests = [
        request("GAZP", instrument_id=1),
        request("RU000A0JQAM6", "RUB", AssetClass.BOND, 2),
        request("TSPX", "USD", AssetClass.FUND, 3),
        request("NOPE123", instrument_id=4),
        request("TSPX", "RUB", AssetClass.FUND, 5),
    ]
    return moex, requests


def test_concurrent_results_equal_the_sequential_ones() -> None:
    moex_seq, requests = _mixed()
    moex_par, _ = _mixed()
    sequential = provider_for(moex_seq, max_workers=1).fetch(requests, SAT)
    concurrent = provider_for(moex_par, max_workers=6).fetch(requests, SAT)
    assert concurrent == sequential
    assert list(concurrent) == [1, 2, 3, 4, 5]
    assert isinstance(concurrent[4], PriceError)


def test_requests_for_different_instruments_overlap() -> None:
    moex, requests = _mixed()
    barrier = threading.Barrier(2, timeout=5)

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path in ("/iss/securities/GAZP.json", "/iss/securities/TSPX.json"):
            barrier.wait()  # both must be in flight at once, or this times out
        return moex(req)

    result = provider_for(handler).fetch([requests[0], requests[2]], SAT)
    assert all(isinstance(quote, Quote) for quote in result.values())


def test_partial_source_down_gives_errors_for_the_failed_instruments_only() -> None:
    moex, requests = _mixed()

    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/iss/securities/TSPX.json":
            return httpx.Response(503)
        return moex(req)

    result = provider_for(handler).fetch(requests, SAT)
    assert isinstance(result[1], Quote) and isinstance(result[2], Quote)
    for failed in (3, 5):
        assert isinstance(result[failed], PriceError)
        assert "MOEX is not answering" in result[failed].message


def test_every_instrument_down_raises_unavailable() -> None:
    _, requests = _mixed()
    with pytest.raises(PriceProviderUnavailable):
        provider_for(lambda req: httpx.Response(500)).fetch(requests, SAT)


# --- source down ---------------------------------------------------------------------------


def test_http_500_retried_once_then_unavailable() -> None:
    calls: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        calls.append(req.url.path)
        return httpx.Response(500)

    with pytest.raises(PriceProviderUnavailable):
        provider_for(handler).fetch([request()], SAT)
    assert len(calls) == 2


def test_a_single_500_is_survived_by_the_retry() -> None:
    moex = Moex({"GAZP": "moex_boards_share.json"}, {"TQBR": "moex_history_share.json"})
    failures = [httpx.Response(502)]

    def handler(req: httpx.Request) -> httpx.Response:
        return failures.pop() if failures else moex(req)

    result = provider_for(handler).fetch([request()], SAT)[1]
    assert isinstance(result, Quote)


def test_timeout_is_retried_once_then_unavailable() -> None:
    calls: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        calls.append(req.url.path)
        raise httpx.ReadTimeout("slow", request=req)

    with pytest.raises(PriceProviderUnavailable):
        provider_for(handler).fetch([request()], SAT)
    assert len(calls) == 2


def test_rate_limit_is_unavailable() -> None:
    with pytest.raises(PriceProviderUnavailable):
        provider_for(lambda req: httpx.Response(429)).fetch([request()], SAT)


def test_unparseable_answer_is_an_error_for_the_instrument_not_a_crash() -> None:
    result = provider_for(lambda req: httpx.Response(200, content=b"<html>oops</html>")).fetch(
        [request()], SAT
    )
    assert isinstance(result[1], PriceError)


# --- find_security (mapping helper) --------------------------------------------------------


def _block(columns: list[str], rows: list[list[Any]]) -> dict[str, Any]:
    return {"columns": columns, "data": rows}


def _lookup_client(found: list[list[Any]], description: list[list[Any]]) -> httpx.Client:
    boards = load("moex_boards_bond.json")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/iss/securities.json":
            columns = ["secid", "isin", "is_traded"]
            return httpx.Response(200, json={"securities": _block(columns, found)})
        payload = {**boards, "description": _block(["name", "title", "value"], description)}
        return httpx.Response(200, content=json.dumps(payload, default=str).encode())

    return httpx.Client(transport=httpx.MockTransport(handler))


def test_find_security_by_isin_returns_primary_board_and_face_value() -> None:
    client = _lookup_client(
        [["RU000A0JQAM6", "RU000A0JQAM6", 1], ["OTHER", "RU0000000000", 1]],
        [["FACEVALUE", "Face value", "1000"], ["FACEUNIT", "Face unit", "SUR"]],
    )
    found = find_security("ru000a0jqam6", client)
    assert found is not None
    assert (found.secid, found.board, found.market) == ("RU000A0JQAM6", "TQCB", "bonds")
    assert found.currency == "RUB"
    assert found.facevalue == D("1000")


def test_find_security_without_exact_match_is_none() -> None:
    client = _lookup_client([["GAZPX", "RU0000000001", 1]], [])
    assert find_security("GAZP", client) is None


# --- live price for a check-in dated today -------------------------------------------------

SHARE_TODAY = "moex_candles_share_today.json"
BOND_TODAY = "moex_candles_bond_today.json"
OLDER_ONLY = "moex_candles_older_only.json"
BOND = "RU000A0JQAM6"


def candles_with(**changes: Any) -> dict[str, Any]:
    payload = load(SHARE_TODAY)
    columns = payload["candles"]["columns"]
    row = dict(zip(columns, payload["candles"]["data"][0], strict=True))
    row.update(changes)
    payload["candles"]["data"] = [[row[column] for column in columns]]
    return payload


def test_parse_today_candle_share() -> None:
    quote = parse_today_candle(
        load(SHARE_TODAY), load("moex_securities_share.json"), TODAY, "RUB", AssetClass.SHARE
    )
    assert quote == Quote(D("123.45000000"), "RUB", TODAY, PriceSource.MOEX)


def test_parse_today_candle_bond_is_percent_of_face() -> None:
    quote = parse_today_candle(
        load(BOND_TODAY), load("moex_securities_bond.json"), TODAY, "RUB", AssetClass.BOND
    )
    # 98.76 % of a 700 face
    assert quote == Quote(D("691.32000000"), "RUB", TODAY, PriceSource.MOEX, face_value=D("700"))


def test_parse_today_candle_bond_rounds_half_up_without_float() -> None:
    securities = load("moex_securities_bond.json")
    securities["securities"]["data"][0][1] = D("1")
    candles = candles_with(close=D("98.1234565"))  # x 1 / 100 = 0.981234565, a tie
    quote = parse_today_candle(candles, securities, TODAY, "RUB", AssetClass.BOND)
    assert isinstance(quote, Quote)
    assert quote.price == D("0.98123457")


@pytest.mark.parametrize(
    "candles",
    [
        load(OLDER_ONLY),
        load("moex_candles_empty.json"),
        candles_with(close=None),
        candles_with(close=D("0")),
        candles_with(volume=0),
        candles_with(volume=None),
        candles_with(begin="garbage"),
        candles_with(begin="2026-11-24 00:00:00"),
        {},
    ],
)
def test_parse_today_candle_without_a_traded_today_candle_is_none(candles: dict[str, Any]) -> None:
    securities = load("moex_securities_share.json")
    assert parse_today_candle(candles, securities, TODAY, "RUB", AssetClass.SHARE) is None


@pytest.mark.parametrize("face", [None, D("0")])
def test_parse_today_candle_bond_without_face_is_none(face: Decimal | None) -> None:
    securities = load("moex_securities_bond.json")
    securities["securities"]["data"][0][1] = face
    assert parse_today_candle(load(BOND_TODAY), securities, TODAY, "RUB", AssetClass.BOND) is None


def test_share_live_price_is_used_for_today() -> None:
    moex = Moex(
        {"GAZP": "moex_boards_share.json"},
        {"TQBR": "moex_history_share.json"},
        securities="moex_securities_share.json",
        candles={"TQBR": SHARE_TODAY},
    )
    result = provider_for(moex).fetch([request()], TODAY)
    assert result == {1: Quote(D("123.45000000"), "RUB", TODAY, PriceSource.MOEX)}
    candles, securities = moex.requests[-2], moex.requests[-1]
    base = "/iss/engines/stock/markets/shares/boards/TQBR/securities/GAZP"
    assert candles.url.path == f"{base}/candles.json"
    assert dict(candles.url.params) == {
        "interval": "24",
        "from": "2026-11-23",
        "till": "2026-11-23",
        "iss.meta": "off",
    }
    assert securities.url.path == f"{base}.json"
    assert dict(securities.url.params) == {
        "iss.only": "securities",
        "securities.columns": "SECID,FACEVALUE,FACEUNIT,CURRENCYID",
        "iss.meta": "off",
    }
    assert not any(path.startswith("/iss/history/") for path in moex.paths)


def test_a_date_after_today_gets_the_live_price_dated_today() -> None:
    moex = Moex(
        {"GAZP": "moex_boards_share.json"},
        {"TQBR": "moex_history_share.json"},
        securities="moex_securities_share.json",
        candles={"TQBR": SHARE_TODAY},
    )
    result = provider_for(moex).fetch([request()], dt.date(2026, 11, 30))[1]
    assert result == Quote(D("123.45000000"), "RUB", TODAY, PriceSource.MOEX)


def test_bond_live_price_is_percent_of_face() -> None:
    moex = Moex(
        {BOND: "moex_boards_bond.json"},
        {"TQCB": "moex_history_bond.json"},
        securities="moex_securities_bond.json",
        candles={"TQCB": BOND_TODAY},
    )
    result = provider_for(moex).fetch([request(BOND, "RUB", AssetClass.BOND)], TODAY)[1]
    assert isinstance(result, Quote)
    assert (result.price, result.face_value, result.price_date) == (
        D("691.32000000"),
        D("700"),
        TODAY,
    )


@pytest.mark.parametrize(
    "candles",
    [OLDER_ONLY, "moex_candles_empty.json"],
)
def test_no_candle_today_falls_back_to_the_history_close(candles: str) -> None:
    moex = Moex(
        {"GAZP": "moex_boards_share.json"},
        {"TQBR": "moex_history_share.json"},
        candles={"TQBR": candles},  # no securities fixture: it must not be requested
    )
    result = provider_for(moex).fetch([request()], TODAY)[1]
    assert result == Quote(D("120.55000000"), "RUB", FRI, PriceSource.MOEX)
    assert not any(
        path.startswith("/iss/engines/") and path.endswith("/GAZP.json") for path in moex.paths
    )


@pytest.mark.parametrize("changes", [{"close": D("0")}, {"volume": 0}])
def test_zero_close_or_volume_falls_back_to_the_history_close(changes: dict[str, Any]) -> None:
    class Zero(Moex):
        def __call__(self, request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/candles.json"):
                return httpx.Response(
                    200, content=json.dumps(candles_with(**changes), default=str).encode()
                )
            return super().__call__(request)

    moex = Zero({"GAZP": "moex_boards_share.json"}, {"TQBR": "moex_history_share.json"})
    result = provider_for(moex).fetch([request()], TODAY)[1]
    assert result == Quote(D("120.55000000"), "RUB", FRI, PriceSource.MOEX)


@pytest.mark.parametrize("status", [404, 500])
def test_a_failing_live_request_falls_back_to_the_history_close(status: int) -> None:
    class Failing(Moex):
        def __call__(self, request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/candles.json"):
                self.requests.append(request)
                return httpx.Response(status)
            return super().__call__(request)

    moex = Failing({"GAZP": "moex_boards_share.json"}, {"TQBR": "moex_history_share.json"})
    result = provider_for(moex).fetch([request()], TODAY)[1]
    assert result == Quote(D("120.55000000"), "RUB", FRI, PriceSource.MOEX)


def test_source_trouble_in_the_live_path_skips_it_for_the_rest_of_the_batch() -> None:
    class Down(Moex):
        def __call__(self, request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/candles.json"):
                self.requests.append(request)
                self.paths.append(request.url.path)
                return httpx.Response(500)
            return super().__call__(request)

    moex = Down({"GAZP": "moex_boards_share.json"}, {"TQBR": "moex_history_share.json"})
    result = provider_for(moex, max_workers=1).fetch(
        [request("GAZP", instrument_id=1), request("GAZP", instrument_id=2)], TODAY
    )
    close = Quote(D("120.55000000"), "RUB", FRI, PriceSource.MOEX)
    assert result == {1: close, 2: close}
    assert len([p for p in moex.paths if p.endswith("/candles.json")]) == 2  # one try + retry


def test_a_4xx_in_the_live_path_does_not_stop_the_live_path_for_others() -> None:
    class Missing(Moex):
        def __call__(self, request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/candles.json"):
                self.paths.append(request.url.path)
                return httpx.Response(404)
            return super().__call__(request)

    moex = Missing({"GAZP": "moex_boards_share.json"}, {"TQBR": "moex_history_share.json"})
    provider_for(moex, max_workers=1).fetch(
        [request("GAZP", instrument_id=1), request("GAZP", instrument_id=2)], TODAY
    )
    assert len([p for p in moex.paths if p.endswith("/candles.json")]) == 2


def test_a_failing_securities_request_falls_back_to_the_history_close() -> None:
    class NoSecurities(Moex):
        def __call__(self, request: httpx.Request) -> httpx.Response:
            if request.url.path.startswith("/iss/engines/") and not request.url.path.endswith(
                "/candles.json"
            ):
                return httpx.Response(404)
            return super().__call__(request)

    moex = NoSecurities(
        {"GAZP": "moex_boards_share.json"},
        {"TQBR": "moex_history_share.json"},
        candles={"TQBR": SHARE_TODAY},
    )
    result = provider_for(moex).fetch([request()], TODAY)[1]
    assert result == Quote(D("120.55000000"), "RUB", FRI, PriceSource.MOEX)


def test_source_down_during_history_still_raises_unavailable() -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path.startswith("/iss/securities/"):
            return httpx.Response(200, content=raw("moex_boards_share.json"))
        return httpx.Response(500)

    with pytest.raises(PriceProviderUnavailable):
        provider_for(handler).fetch([request()], TODAY)


def test_past_date_sends_neither_live_request() -> None:
    moex = Moex({"GAZP": "moex_boards_share.json"}, {"TQBR": "moex_history_share.json"})
    result = provider_for(moex).fetch([request()], FRI)  # no candles/securities: would fail
    assert isinstance(result[1], Quote)
    assert not any(path.startswith("/iss/engines/") for path in moex.paths)


def test_live_quote_on_the_second_board_when_the_first_has_none() -> None:
    moex = Moex(
        {"GAZP": "moex_boards_share_two_boards.json"},
        {"TQBR": "moex_history_share.json", "TQTF": "moex_history_share.json"},
        securities="moex_securities_share.json",
        candles={"TQBR": OLDER_ONLY, "TQTF": SHARE_TODAY},
    )
    result = provider_for(moex).fetch([request()], TODAY)[1]
    assert result == Quote(D("123.45000000"), "RUB", TODAY, PriceSource.MOEX)
    asked = [path.split("/boards/")[1].split("/")[0] for path in moex.paths if "/candles" in path]
    assert asked == ["TQBR", "TQTF"]


def test_today_is_read_once_per_fetch() -> None:
    days = iter([TODAY, dt.date(2026, 11, 24), dt.date(2026, 11, 25)])
    moex = Moex(
        {"GAZP": "moex_boards_share.json", BOND: "moex_boards_bond.json"},
        {"TQBR": "moex_history_share.json", "TQCB": "moex_history_bond.json"},
        securities="moex_securities_share.json",
        candles={"TQBR": SHARE_TODAY, "TQCB": BOND_TODAY},
    )
    provider = MoexProvider(
        client=httpx.Client(transport=httpx.MockTransport(moex)),
        max_workers=1,
        today=lambda: next(days),
    )
    result = provider.fetch(
        [request("GAZP", instrument_id=1), request("GAZP", instrument_id=2)], TODAY
    )
    assert {q.price_date for q in result.values() if isinstance(q, Quote)} == {TODAY}


def test_concurrent_live_results_equal_the_sequential_ones() -> None:
    def build() -> tuple[Moex, list[PriceRequest]]:
        moex = Moex(
            {"GAZP": "moex_boards_share.json", BOND: "moex_boards_bond.json"},
            {"TQBR": "moex_history_share.json", "TQCB": "moex_history_bond.json"},
            securities="moex_securities_bond.json",  # share rows carry no face: fine, RUB below
            candles={"TQBR": SHARE_TODAY, "TQCB": BOND_TODAY},
        )
        return moex, [
            request("GAZP", instrument_id=1),
            request(BOND, "RUB", AssetClass.BOND, 2),
        ]

    moex_seq, requests = build()
    moex_par, _ = build()
    sequential = provider_for(moex_seq, max_workers=1).fetch(requests, TODAY)
    concurrent = provider_for(moex_par, max_workers=6).fetch(requests, TODAY)
    assert concurrent == sequential
    assert all(isinstance(q, Quote) and q.price_date == TODAY for q in concurrent.values())


@pytest.mark.skipif(os.environ.get("WALLET_LIVE_MOEX") != "1", reason="set WALLET_LIVE_MOEX=1")
def test_live_moex() -> None:
    result = MoexProvider().fetch([request("GAZP")], dt.date.today())[1]
    assert isinstance(result, Quote) and result.ccy == "RUB" and result.price > 0
