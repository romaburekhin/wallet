"""MOEX bond dates lookup against a mock transport (made-up securities)."""

import datetime as dt
import json

import httpx
import pytest

from app.providers import moex
from app.providers.moex import MoexProvider
from app.providers.prices import BondDates

COLUMNS = ["SECID", "BOARDID", "MATDATE", "CALLOPTIONDATE", "PUTOPTIONDATE"]


def _answer(rows: list[list], columns: list[str] = COLUMNS) -> httpx.Response:
    body = {"securities": {"columns": columns, "data": rows}}
    return httpx.Response(200, content=json.dumps(body).encode())


def _provider(handler) -> MoexProvider:
    return MoexProvider(httpx.Client(transport=httpx.MockTransport(handler)))


def _asked(request: httpx.Request) -> list[str]:
    return request.url.params["securities"].split(",")


def test_one_batched_request_with_the_expected_query() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return _answer(
            [
                ["TEST1", "TQCB", "2030-05-01", "2028-05-01", "2027-05-01"],
                ["TEST2", "TQOB", "2031-01-01", None, None],
            ]
        )

    result = _provider(handler).fetch_bond_dates(["TEST2", "TEST1"])

    (request,) = seen
    assert request.url.path == "/iss/engines/stock/markets/bonds/securities.json"
    assert dict(request.url.params) == {
        "securities": "TEST1,TEST2",
        "iss.only": "securities",
        "iss.meta": "off",
        "securities.columns": "SECID,BOARDID,MATDATE,CALLOPTIONDATE,PUTOPTIONDATE",
    }
    assert result == {
        "TEST1": BondDates(
            maturity=dt.date(2030, 5, 1), put=dt.date(2027, 5, 1), call=dt.date(2028, 5, 1)
        ),
        "TEST2": BondDates(maturity=dt.date(2031, 1, 1), put=None, call=None),
    }


def test_one_entry_per_security_main_board_first() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _answer(
            [
                ["TEST1", "SPOB", "2030-05-01", None, "2025-01-01"],
                ["TEST1", "TQCB", "2030-05-01", None, None],
                ["TEST1", "PSOB", "2030-05-01", None, "2025-01-01"],
                ["OTHER", "TQCB", "2030-05-01", None, None],  # not asked for
            ]
        )

    result = _provider(handler).fetch_bond_dates(["TEST1"])

    assert result == {"TEST1": BondDates(maturity=dt.date(2030, 5, 1), put=None, call=None)}


@pytest.mark.parametrize("value", ["0000-00-00", "", None])
def test_no_date_is_null(value: object) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _answer([["TEST1", "TQCB", value, value, "2027-01-01"]])

    result = _provider(handler).fetch_bond_dates(["TEST1"])

    assert result == {"TEST1": BondDates(maturity=None, put=dt.date(2027, 1, 1), call=None)}


@pytest.mark.parametrize("value", ["soon", "2030-02-30", "0000-00-01", 20300101, False])
@pytest.mark.parametrize("column", [2, 3, 4], ids=["maturity", "call", "put"])
def test_an_unreadable_date_leaves_the_bond_out(value: object, column: int) -> None:
    bad: list = ["TEST1", "TQCB", "2030-01-01", None, None]
    bad[column] = value
    good = ["TEST2", "TQCB", "2031-01-01", None, None]

    result = _provider(lambda request: _answer([bad, good])).fetch_bond_dates(["TEST1", "TEST2"])

    assert sorted(result) == ["TEST2"]


def test_only_the_chosen_board_row_is_read() -> None:
    rows = [
        ["TEST1", "SPOB", "soon", None, None],
        ["TEST1", "TQCB", "2030-01-01", None, None],
        ["TEST2", "TQCB", "soon", None, None],
        ["TEST2", "SPOB", "2030-01-01", None, None],
    ]

    result = _provider(lambda request: _answer(rows)).fetch_bond_dates(["TEST1", "TEST2"])

    assert result == {"TEST1": BondDates(maturity=dt.date(2030, 1, 1), put=None, call=None)}


def test_an_unreadable_date_is_warned_about(monkeypatch: pytest.MonkeyPatch) -> None:
    warned: list[str] = []
    monkeypatch.setattr(moex.logger, "warning", lambda message, *args: warned.append(message))

    _provider(lambda r: _answer([["TEST1", "TQCB", "soon", None, None]])).fetch_bond_dates(
        ["TEST1"]
    )

    assert len(warned) == 1 and "unreadable date" in warned[0]


def test_ids_are_chunked_by_ten() -> None:
    sizes: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        asked = _asked(request)
        sizes.append(len(asked))
        return _answer([[secid, "TQCB", "2030-01-01", None, None] for secid in asked])

    ids = [f"TEST{n:02d}" for n in range(23)]

    result = _provider(handler).fetch_bond_dates(ids)

    assert sorted(sizes) == [3, 10, 10]
    assert sorted(result) == ids


def test_a_redeemed_bond_is_simply_absent() -> None:
    assert _provider(lambda request: _answer([])).fetch_bond_dates(["TEST1"]) == {}


def test_nothing_to_ask_means_no_request() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no request expected")

    assert _provider(handler).fetch_bond_dates([]) == {}
    assert _provider(handler).fetch_bond_dates(["A,B"]) == {}


@pytest.mark.parametrize(
    "bad",
    [
        httpx.Response(500),
        httpx.Response(404),
        httpx.Response(200, content=b"<html>"),
        _answer([["TEST10", "TQCB"]], ["SECID", "BOARDID"]),  # columns renamed or missing
    ],
    ids=["down", "not-found", "not-json", "no-columns"],
)
def test_a_failed_chunk_leaves_the_others(bad: httpx.Response) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        asked = _asked(request)
        if "TEST10" in asked:
            return bad
        return _answer([[secid, "TQCB", "2030-01-01", None, None] for secid in asked])

    result = _provider(handler).fetch_bond_dates([f"TEST{n:02d}" for n in range(11)])

    assert sorted(result) == [f"TEST{n:02d}" for n in range(10)]


def test_a_down_source_is_retried_once_and_returns_nothing() -> None:
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        raise httpx.ConnectTimeout("slow")

    assert _provider(handler).fetch_bond_dates(["TEST1"]) == {}
    assert len(calls) == 2
