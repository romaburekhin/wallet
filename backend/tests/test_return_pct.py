"""Chance of return on receivables: net worth counts only the expected share of money owed."""

import datetime as dt
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db import engine
from app.main import app
from app.models import Position, SnapshotItem, SnapshotRevision
from app.services.snapshots import breakdown_by_currency
from app.services.valuation import value_base_of
from tests.conftest import FakeFxProvider
from tests.test_checkin_api import (
    D1,
    D2,
    D3,
    _by_position,
    _create,
    _finalize,
    _position,
    _put_rates,
    _upsert,
)

client = TestClient(app)
D = Decimal


def _loan(pct: int = 50, **overrides: object) -> dict:
    fields = {"name": "Loan", "asset_class": "receivable", "return_pct": pct} | overrides
    return _position(**fields)


def _patch(position: dict, **changes: object) -> dict:
    response = client.patch(f"/api/positions/{position['id']}", json=changes)
    assert response.status_code == 200, response.text
    return response.json()


def _detail(snapshot: dict) -> dict:
    return client.get(f"/api/snapshots/{snapshot['id']}").json()


def _row(snapshot: dict, position: dict) -> dict:
    return _by_position(_detail(snapshot))[position["id"]]


def _position_now(position: dict) -> dict:
    positions = client.get("/api/positions?include_archived=true").json()
    return next(p for p in positions if p["id"] == position["id"])


def _reopen(snapshot: dict) -> None:
    response = client.post(f"/api/snapshots/{snapshot['id']}/reopen", json={"reason": "typo"})
    assert response.status_code == 200, response.text


def _discard(snapshot: dict) -> None:
    assert client.delete(f"/api/snapshots/{snapshot['id']}").status_code == 204


def _filled(date: str, position: dict, value: str = "1000") -> dict:
    draft = _create(date)
    _upsert(draft["id"], [{"position_id": position["id"], "value_ccy": value}])
    return draft


def _final(date: str, position: dict, value: str = "1000") -> dict:
    draft = _filled(date, position, value)
    _finalize(draft["id"])
    return draft


def _assert_row(row: dict, pct: int, value_base: str, asset_class: str = "receivable") -> None:
    assert (row["asset_class"], row["return_pct"]) == (asset_class, pct)
    assert D(row["value_base"]) == D(value_base)


# --- valuation -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("value_ccy", "rate", "pct", "expected"),
    [
        ("100.005", "1", 50, "50.00"),  # rounding before the share would give 50.01
        ("1.01", "1", 50, "0.51"),  # half up
        ("-1.01", "1", 50, "-0.51"),
        ("1000", "90.5", 0, "0.00"),
        ("1000", "90.5", 100, "90500.00"),
    ],
)
def test_value_base_rounds_once(value_ccy: str, rate: str, pct: int, expected: str) -> None:
    assert value_base_of(D(value_ccy), D(rate), pct) == D(expected)


def test_value_base_is_exact_beyond_the_default_precision() -> None:
    # The exact result ends in ...4999999999 past 28 digits and must round down.
    assert value_base_of(D("100000059999999.9999"), D("1000.00000001"), 1) == D(
        "1000000600010000.00"
    )


def test_by_currency_counts_the_share_and_rounds_once() -> None:
    class Item:
        ccy = "RUB"
        value_ccy = D("0.0001")
        value_base = D("0.00")
        return_pct = 50

    result = breakdown_by_currency([Item(), Item()])
    assert result[0].value_ccy == D("0.0001")


# --- positions -----------------------------------------------------------------------------


def test_position_default_and_create() -> None:
    assert _position()["return_pct"] == 100
    assert _loan(0)["return_pct"] == 0


@pytest.mark.parametrize("pct", [-1, 101, None, "half"])
def test_position_rejects_bad_share(pct: object) -> None:
    body = {"name": "L", "asset_class": "receivable", "ccy": "RUB", "return_pct": pct}
    assert client.post("/api/positions", json=body).status_code == 422
    loan = _loan(70)
    response = client.patch(f"/api/positions/{loan['id']}", json={"return_pct": pct})
    assert response.status_code == 422
    assert _position_now(loan)["return_pct"] == 70


def test_only_receivables_may_differ_from_100() -> None:
    body = {"name": "B", "asset_class": "bank_cash", "ccy": "RUB", "return_pct": 90}
    assert client.post("/api/positions", json=body).status_code == 422
    bank = _position()
    url = f"/api/positions/{bank['id']}"
    assert client.patch(url, json={"return_pct": 90}).status_code == 422
    assert _patch(bank, return_pct=100)["return_pct"] == 100
    loan = _loan(50, name="L2")
    url = f"/api/positions/{loan['id']}"
    body = {"asset_class": "bank_cash", "return_pct": 50}
    assert client.patch(url, json=body).status_code == 422
    assert _position_now(loan)["return_pct"] == 50


def test_becoming_a_receivable_accepts_a_share_and_leaving_resets_it() -> None:
    bank = _position()
    assert _patch(bank, asset_class="receivable", return_pct=30)["return_pct"] == 30
    assert _patch(bank, asset_class="bank_cash")["return_pct"] == 100


@pytest.mark.parametrize(
    ("asset_class", "pct"), [("receivable", -1), ("receivable", 101), ("bank_cash", 99)]
)
@pytest.mark.parametrize("table", ["positions", "snapshot_items"])
def test_database_checks(table: str, asset_class: str, pct: int) -> None:
    sql = {
        "positions": "INSERT INTO positions (name, asset_class, ccy, return_pct)"
        " VALUES ('P', :cls, 'RUB', :pct)",
        "snapshot_items": "WITH s AS (INSERT INTO snapshots (date, status, source)"
        " VALUES ('2026-01-03', 'final', 'app') RETURNING id)"
        " INSERT INTO snapshot_items"
        " (snapshot_id, asset_class, ccy, fx_rate, value_ccy, value_base, return_pct)"
        " SELECT id, :cls, 'RUB', 1, 1, 1, :pct FROM s",
    }[table]
    with pytest.raises(IntegrityError), engine.begin() as conn:
        conn.execute(text(sql), {"cls": asset_class, "pct": pct})


def test_database_default_is_100(session: Session) -> None:
    session.execute(
        text("INSERT INTO positions (name, asset_class, ccy) VALUES ('P', 'receivable', 'RUB')")
    )
    assert session.scalars(select(Position.return_pct)).one() == 100


# --- weeks ---------------------------------------------------------------------------------


@pytest.mark.parametrize(("pct", "expected"), [(0, "0"), (33, "330.00"), (100, "1000")])
def test_row_counts_the_share_everywhere(pct: int, expected: str) -> None:
    loan = _loan(pct)
    bank = _position()
    draft = _create(D1)
    detail = _upsert(
        draft["id"],
        [
            {"position_id": loan["id"], "value_ccy": "1000"},
            {"position_id": bank["id"], "value_ccy": "500"},
        ],
    )
    _assert_row(_by_position(detail)[loan["id"]], pct, expected)
    assert D(_by_position(detail)[loan["id"]]["value_ccy"]) == 1000
    net = D(expected) + 500
    assert D(detail["totals"]["net_worth_base"]) == net
    [by_ccy] = detail["by_currency"]
    assert D(by_ccy["value_ccy"]) == net == D(by_ccy["value_base"])
    by_class = {r["asset_class"]: D(r["value_base"]) for r in detail["by_asset_class"]}
    assert by_class["receivable"] == D(expected)
    _finalize(draft["id"])
    assert D(client.get("/api/snapshots").json()[0]["totals"]["net_worth_base"]) == net
    [point] = client.get("/api/history/by-asset-class").json()
    by_class = {r["asset_class"]: D(r["value_base"]) for r in point["by_asset_class"]}
    assert by_class["receivable"] == D(expected)


def test_new_week_carries_the_full_amount_at_the_current_share() -> None:
    loan = _loan(50)
    first = _final(D1, loan)
    _patch(loan, return_pct=20)
    second = _create(D2)
    row = _row(second, loan)
    assert D(row["value_ccy"]) == 1000
    _assert_row(row, 20, "200")
    _assert_row(_row(first, loan), 50, "500")


def test_checkin_draft_follows_a_patch_and_final_weeks_do_not() -> None:
    loan = _loan(50)
    first = _final(D1, loan)
    second = _create(D2)
    _patch(loan, return_pct=10)
    _assert_row(_row(second, loan), 10, "100")
    _assert_row(_row(first, loan), 50, "500")


def test_patch_without_share_leaves_the_draft_row() -> None:
    loan = _loan(50)
    draft = _filled(D1, loan)
    _patch(loan, comment="x")
    _assert_row(_row(draft, loan), 50, "500")


def test_reopened_week_edited_by_balance_keeps_its_share() -> None:
    loan = _loan(50)
    first = _final(D1, loan)
    _patch(loan, return_pct=20)
    _reopen(first)
    detail = _upsert(first["id"], [{"position_id": loan["id"], "value_ccy": "2000"}])
    _assert_row(_by_position(detail)[loan["id"]], 50, "1000")


def test_reopened_week_takes_a_patch_even_with_the_same_value() -> None:
    loan = _loan(50)
    first = _final(D1, loan)
    _patch(loan, return_pct=20)
    _reopen(first)
    _assert_row(_row(first, loan), 50, "500")
    _patch(loan, return_pct=20)
    _assert_row(_row(first, loan), 20, "200")


def test_row_added_to_a_reopened_week_takes_the_position_share() -> None:
    loan = _loan(50)
    first = _final(D1, loan)
    _reopen(first)
    late = _loan(25, name="Late loan")
    detail = _upsert(first["id"], [{"position_id": late["id"], "value_ccy": "1000"}])
    _assert_row(_by_position(detail)[late["id"]], 25, "250")


def test_discard_restores_the_share_and_value(session: Session) -> None:
    loan = _loan(50)
    first = _final(D1, loan)
    _reopen(first)
    [revision] = session.scalars(select(SnapshotRevision)).all()
    assert revision.items_before[0]["return_pct"] == 50
    _patch(loan, return_pct=20)
    _discard(first)
    _assert_row(_row(first, loan), 50, "500")


def test_discard_of_an_old_revision_without_the_key_restores_100(session: Session) -> None:
    loan = _loan(100)
    first = _final(D1, loan)
    _reopen(first)
    session.execute(
        text(
            "UPDATE snapshot_revisions SET items_before ="
            " (SELECT jsonb_agg(e - 'return_pct') FROM jsonb_array_elements(items_before) e)"
        )
    )
    session.commit()
    _patch(loan, return_pct=20)
    _discard(first)
    _assert_row(_row(first, loan), 100, "1000")


def test_rate_change_and_date_change_keep_the_share(fx_provider: FakeFxProvider) -> None:
    loan = _loan(50, ccy="USD")
    _put_rates(D1, USD="90")
    draft = _filled(D1, loan)
    _assert_row(_row(draft, loan), 50, "45000")
    _put_rates(D1, USD="80")
    _assert_row(_row(draft, loan), 50, "40000")
    fx_provider.by_date[dt.date.fromisoformat(D2)] = D("70")
    response = client.patch(f"/api/snapshots/{draft['id']}", json={"date": D2})
    assert response.status_code == 200, response.text
    _assert_row(_row(draft, loan), 50, "35000")


def test_currency_change_keeps_or_takes_the_share() -> None:
    loan = _loan(50)
    _put_rates(D1, USD="90")
    draft = _filled(D1, loan)
    _patch(loan, ccy="USD")
    _assert_row(_row(draft, loan), 50, "45000")
    _patch(loan, ccy="RUB", return_pct=10)
    _assert_row(_row(draft, loan), 10, "100")


def test_reopened_week_with_currency_and_share_keeps_the_currency() -> None:
    loan = _loan(50)
    _put_rates(D1, USD="90")
    first = _final(D1, loan)
    _reopen(first)
    _patch(loan, ccy="USD", return_pct=10)
    row = _row(first, loan)
    assert row["ccy"] == "RUB"
    _assert_row(row, 10, "100")


def test_share_that_makes_a_row_too_large_is_rejected() -> None:
    loan = _loan(0, ccy="USD")
    _put_rates(D1, USD="1000000")
    draft = _filled(D1, loan, "100000000000")
    response = client.patch(f"/api/positions/{loan['id']}", json={"return_pct": 100})
    assert response.status_code == 422, response.text
    assert _position_now(loan)["return_pct"] == 0
    _assert_row(_row(draft, loan), 0, "0")


# --- reclassification ----------------------------------------------------------------------


def test_receivable_to_another_balance_class_moves_the_draft_row() -> None:
    loan = _loan(50)
    draft = _filled(D1, loan)
    assert _patch(loan, asset_class="bank_cash")["return_pct"] == 100
    _assert_row(_row(draft, loan), 100, "1000", "bank_cash")


def test_receivable_to_another_class_with_share_100_and_currency() -> None:
    loan = _loan(50)
    _put_rates(D1, USD="90")
    draft = _filled(D1, loan)
    _patch(loan, asset_class="deposit", return_pct=100, ccy="USD")
    _assert_row(_row(draft, loan), 100, "90000", "deposit")


def test_balance_class_to_receivable_takes_the_position_share() -> None:
    bank = _position()
    draft = _filled(D1, bank)
    _patch(bank, asset_class="receivable")
    _assert_row(_row(draft, bank), 100, "1000")
    _patch(bank, asset_class="bank_cash")
    _patch(bank, asset_class="receivable", return_pct=40)
    _assert_row(_row(draft, bank), 40, "400")


def test_balance_class_to_receivable_with_share_and_currency() -> None:
    bank = _position()
    _put_rates(D1, USD="90")
    draft = _filled(D1, bank)
    _patch(bank, asset_class="receivable", return_pct=40, ccy="USD")
    _assert_row(_row(draft, bank), 40, "36000")


def test_row_that_keeps_receivable_because_the_sign_forbids_keeps_its_share() -> None:
    loan = _loan(50)
    draft = _filled(D1, loan)
    assert _patch(loan, asset_class="liability")["return_pct"] == 100
    _assert_row(_row(draft, loan), 50, "500")


def test_row_that_keeps_receivable_because_the_kinds_differ_keeps_its_share() -> None:
    loan = _loan(50)
    draft = _filled(D1, loan)
    instrument = client.post(
        "/api/instruments",
        json={"asset_class": "fund", "ticker": "IDX", "name": "Index", "ccy": "RUB"},
    ).json()
    changes = {"asset_class": "fund", "instrument_id": instrument["id"], "return_pct": 100}
    assert _patch(loan, **changes)["return_pct"] == 100
    _assert_row(_row(draft, loan), 50, "500")
    # Back to a receivable: the check-in draft row follows the position again.
    _patch(loan, asset_class="receivable", instrument_id=None)
    _assert_row(_row(draft, loan), 100, "1000")


def test_reopened_receivable_row_keeps_its_share_on_reclassification() -> None:
    loan = _loan(50)
    first = _final(D1, loan)
    _reopen(first)
    _patch(loan, asset_class="bank_cash", return_pct=100)
    _assert_row(_row(first, loan), 50, "500")
    detail = _upsert(first["id"], [{"position_id": loan["id"], "value_ccy": "2000"}])
    _assert_row(_by_position(detail)[loan["id"]], 50, "1000")


def test_reopened_row_of_another_class_ignores_the_new_share() -> None:
    bank = _position()
    first = _final(D1, bank)
    _reopen(first)
    _patch(bank, asset_class="receivable", return_pct=30)
    _assert_row(_row(first, bank), 100, "1000", "bank_cash")


def test_final_weeks_survive_a_reclassification() -> None:
    loan = _loan(50)
    first = _final(D1, loan)
    _final(D2, loan)
    third = _create(D3)
    _patch(loan, asset_class="bank_cash")
    _assert_row(_row(first, loan), 50, "500")
    _assert_row(_row(third, loan), 100, "1000", "bank_cash")


def test_stored_rows_hold_the_share(session: Session) -> None:
    loan = _loan(50)
    _final(D1, loan)
    assert session.scalars(select(SnapshotItem.return_pct)).all() == [50]


def _fund() -> int:
    body = {"asset_class": "fund", "ticker": "IDX", "name": "Index", "ccy": "RUB"}
    return client.post("/api/instruments", json=body).json()["id"]


def test_row_left_behind_by_a_kind_change_moves_to_a_later_balance_class() -> None:
    loan = _loan(50)
    draft = _filled(D1, loan)
    _patch(loan, asset_class="fund", instrument_id=_fund())
    _patch(loan, asset_class="bank_cash", instrument_id=None)
    _assert_row(_row(draft, loan), 100, "1000", "bank_cash")


def test_row_left_behind_by_a_kind_change_moves_to_a_receivable() -> None:
    bank = _position()
    draft = _filled(D1, bank)
    _patch(bank, asset_class="fund", instrument_id=_fund())
    _patch(bank, asset_class="receivable", instrument_id=None, return_pct=40)
    _assert_row(_row(draft, bank), 40, "400")


def test_share_of_100_on_a_non_receivable_touches_no_row() -> None:
    loan = _loan(50)
    first = _final(D1, loan)
    _reopen(first)
    _patch(loan, asset_class="bank_cash")
    assert _patch(loan, return_pct=100)["return_pct"] == 100
    _assert_row(_row(first, loan), 50, "500")
