"""Reopen, cancel-edit, class handling and concurrency edge cases of the check-in."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.main import app
from app.models import Snapshot, SnapshotItem, SnapshotRevision
from app.services import checkin
from tests.test_checkin_api import (
    D1,
    D2,
    D3,
    _by_position,
    _create,
    _finalize,
    _position,
    _put_rates,
    _share,
    _upsert,
)

client = TestClient(app)


def _reopen(snapshot_id: int, reason: str = "fix") -> dict:
    response = client.post(f"/api/snapshots/{snapshot_id}/reopen", json={"reason": reason})
    assert response.status_code == 200, response.text
    return response.json()


def _item_view(detail: dict) -> list[dict]:
    """Items without the row id (ids are not part of what a cancel restores)."""
    return sorted(
        ({k: v for k, v in item.items() if k != "id"} for item in detail["items"]),
        key=lambda item: item["position_id"],
    )


def _fund_instrument(ccy: str = "USD", ticker: str = "UFND") -> int:
    response = client.post(
        "/api/instruments",
        json={"asset_class": "fund", "ticker": ticker, "name": ticker, "ccy": ccy},
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


# --- cancel edit --------------------------------------------------------------------------


def test_discarding_a_reopened_snapshot_restores_it_exactly(session: Session) -> None:
    bank = _position(name="Bank")
    debt = _position(name="Loan", asset_class="liability")
    share = _share()
    _put_rates(D1, USD="90.5")
    draft = _create(D1)
    _upsert(
        draft["id"],
        [
            {"position_id": bank["id"], "value_ccy": "1234.56"},
            {"position_id": debt["id"], "value_ccy": "-99.99"},
            {"position_id": share["id"], "qty": "2.12345678", "price": "10.3333"},
        ],
    )
    original = _finalize(draft["id"])
    finalized_at = session.get(Snapshot, draft["id"]).finalized_at
    assert finalized_at is not None

    assert draft["reopened"] is False  # a new week's draft
    assert original["reopened"] is False  # a final snapshot
    reopened = _reopen(draft["id"])
    assert reopened["reopened"] is True
    _put_rates(D1, USD="100")  # recomputes the draft rows
    _upsert(draft["id"], [{"position_id": bank["id"], "value_ccy": "1"}])
    client.delete(f"/api/snapshots/{draft['id']}/items/{debt['id']}")

    response = client.delete(f"/api/snapshots/{draft['id']}")
    assert response.status_code == 204

    restored = client.get(f"/api/snapshots/{draft['id']}").json()
    assert restored["status"] == "final"
    assert restored["reopened"] is False
    assert _item_view(restored) == _item_view(original)  # values and asset_class
    assert restored["totals"] == original["totals"]
    session.expire_all()
    assert session.get(Snapshot, draft["id"]).finalized_at == finalized_at
    revision = session.scalars(select(SnapshotRevision)).one()
    assert revision.cancelled_at is not None
    assert revision.finalized_at_before == finalized_at

    # The snapshot is a normal final one again: a new draft can start, and it can be reopened.
    assert client.post("/api/snapshots", json={"date": D2}).status_code == 201


def test_cancelled_snapshot_can_be_reopened_and_cancelled_again(session: Session) -> None:
    bank = _position()
    draft = _create(D1)
    _upsert(draft["id"], [{"position_id": bank["id"], "value_ccy": "5"}])
    _finalize(draft["id"])
    for _ in range(2):
        _reopen(draft["id"])
        _upsert(draft["id"], [{"position_id": bank["id"], "value_ccy": "6"}])
        assert client.delete(f"/api/snapshots/{draft['id']}").status_code == 204
    revisions = session.scalars(select(SnapshotRevision)).all()
    assert len(revisions) == 2
    assert all(r.cancelled_at is not None for r in revisions)
    detail = client.get(f"/api/snapshots/{draft['id']}").json()
    assert _by_position(detail)[bank["id"]]["value_ccy"] == "5.0000"


def test_discarding_a_plain_draft_deletes_it(session: Session) -> None:
    _position()
    draft = _create(D1)
    assert client.delete(f"/api/snapshots/{draft['id']}").status_code == 204
    assert client.get(f"/api/snapshots/{draft['id']}").status_code == 404
    assert session.scalars(select(SnapshotRevision)).all() == []


def test_revisions_block_hard_deleting_a_snapshot(session: Session) -> None:
    from sqlalchemy.exc import IntegrityError

    bank = _position()
    draft = _create(D1)
    _upsert(draft["id"], [{"position_id": bank["id"], "value_ccy": "5"}])
    _finalize(draft["id"])
    _reopen(draft["id"])
    snapshot = session.get(Snapshot, draft["id"])
    session.delete(snapshot)
    with pytest.raises(IntegrityError):
        session.commit()
    session.rollback()


# --- asset class of items ------------------------------------------------------------------


def test_reopened_snapshot_keeps_the_class_of_existing_rows() -> None:
    bank = _position(name="Savings")
    draft = _create(D1)
    _upsert(draft["id"], [{"position_id": bank["id"], "value_ccy": "10"}])
    _finalize(draft["id"])
    client.patch(f"/api/positions/{bank['id']}", json={"asset_class": "liability"})
    _reopen(draft["id"])
    # Validated against the row's own class (bank_cash): a positive balance is fine.
    detail = _upsert(draft["id"], [{"position_id": bank["id"], "value_ccy": "20"}])
    row = _by_position(detail)[bank["id"]]
    assert row["asset_class"] == "bank_cash"
    assert row["value_ccy"] == "20.0000"


def test_new_row_in_a_reopened_snapshot_uses_the_position_class() -> None:
    first = _position(name="First")
    draft = _create(D1)
    _upsert(draft["id"], [{"position_id": first["id"], "value_ccy": "1"}])
    _finalize(draft["id"])
    debt = _position(name="New debt", asset_class="liability")
    _reopen(draft["id"])
    url = f"/api/snapshots/{draft['id']}/items"
    assert client.put(url, json=[{"position_id": debt["id"], "value_ccy": "5"}]).status_code == 422
    detail = _upsert(draft["id"], [{"position_id": debt["id"], "value_ccy": "-5"}])
    assert _by_position(detail)[debt["id"]]["asset_class"] == "liability"


def test_checkin_draft_row_follows_a_same_kind_reclassification() -> None:
    bank = _position(name="Savings")
    draft = _create(D1)
    client.patch(f"/api/positions/{bank['id']}", json={"asset_class": "deposit"})
    detail = client.get(f"/api/snapshots/{draft['id']}").json()
    assert _by_position(detail)[bank["id"]]["asset_class"] == "deposit"


def test_checkin_draft_row_follows_a_security_to_security_reclassification() -> None:
    share = _share()
    _put_rates(D1, USD="90")
    draft = _create(D1)
    response = client.patch(
        f"/api/positions/{share['id']}",
        json={"asset_class": "fund", "instrument_id": _fund_instrument()},
    )
    assert response.status_code == 200
    detail = client.get(f"/api/snapshots/{draft['id']}").json()
    assert _by_position(detail)[share["id"]]["asset_class"] == "fund"


def test_checkin_draft_row_is_left_alone_when_the_kind_changes() -> None:
    bank = _position(name="Usd bank", ccy="USD")
    _put_rates(D1, USD="90")
    draft = _create(D1)
    response = client.patch(
        f"/api/positions/{bank['id']}",
        json={"asset_class": "fund", "instrument_id": _fund_instrument()},
    )
    assert response.status_code == 200
    detail = client.get(f"/api/snapshots/{draft['id']}").json()
    assert _by_position(detail)[bank["id"]]["asset_class"] == "bank_cash"
    # The next upsert validates against the new class.
    url = f"/api/snapshots/{draft['id']}/items"
    assert client.put(url, json=[{"position_id": bank["id"], "value_ccy": "1"}]).status_code == 422
    detail = _upsert(draft["id"], [{"position_id": bank["id"], "qty": "1", "price": "2"}])
    assert _by_position(detail)[bank["id"]]["asset_class"] == "fund"


def test_checkin_draft_row_is_left_alone_when_liability_sign_would_break() -> None:
    owed = _position(name="Someone")
    draft = _create(D1)
    _upsert(draft["id"], [{"position_id": owed["id"], "value_ccy": "100"}])
    client.patch(f"/api/positions/{owed['id']}", json={"asset_class": "liability"})
    detail = client.get(f"/api/snapshots/{draft['id']}").json()
    assert _by_position(detail)[owed["id"]]["asset_class"] == "bank_cash"
    url = f"/api/snapshots/{draft['id']}/items"
    assert (
        client.put(url, json=[{"position_id": owed["id"], "value_ccy": "100"}]).status_code == 422
    )
    _upsert(draft["id"], [{"position_id": owed["id"], "value_ccy": "-100"}])


def test_reopened_snapshot_row_is_not_synced_on_reclassification() -> None:
    bank = _position(name="Savings")
    draft = _create(D1)
    _upsert(draft["id"], [{"position_id": bank["id"], "value_ccy": "10"}])
    _finalize(draft["id"])
    _reopen(draft["id"])
    client.patch(f"/api/positions/{bank['id']}", json={"asset_class": "deposit"})
    detail = client.get(f"/api/snapshots/{draft['id']}").json()
    assert _by_position(detail)[bank["id"]]["asset_class"] == "bank_cash"


# --- class-kind changes when copying a draft -----------------------------------------------


def test_security_turned_balance_copies_qty_times_price_as_the_balance() -> None:
    share = _share()
    _put_rates(D1, USD="90")
    first = _create(D1)
    _upsert(first["id"], [{"position_id": share["id"], "qty": "4", "price": "12.5"}])
    _finalize(first["id"])
    response = client.patch(
        f"/api/positions/{share['id']}", json={"asset_class": "bank_cash", "instrument_id": None}
    )
    assert response.status_code == 200, response.text
    row = _by_position(_create(D2))[share["id"]]
    assert row["asset_class"] == "bank_cash"
    assert row["value_ccy"] == "50.0000"
    assert row["qty"] is None
    assert row["price"] is None


def test_balance_turned_security_starts_at_zero() -> None:
    bank = _position(name="Usd bank", ccy="USD")
    _put_rates(D1, USD="90")
    first = _create(D1)
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "100"}])
    _finalize(first["id"])
    response = client.patch(
        f"/api/positions/{bank['id']}",
        json={"asset_class": "fund", "instrument_id": _fund_instrument()},
    )
    assert response.status_code == 200, response.text
    row = _by_position(_create(D2))[bank["id"]]
    assert row["asset_class"] == "fund"
    assert (row["qty"], row["price"], row["value_ccy"]) == (
        "0.00000000",
        "0.00000000",
        "0.0000",
    )


# --- issues on reopened snapshots -----------------------------------------------------------


def test_reopened_snapshot_has_no_missing_position_but_flags_archived() -> None:
    kept = _position(name="Kept")
    gone = _position(name="Gone")
    draft = _create(D1)
    _finalize(draft["id"])
    newcomer = _position(name="Newcomer")
    client.patch(f"/api/positions/{gone['id']}", json={"is_active": False})
    detail = _reopen(draft["id"])
    assert [(i["code"], i["position_id"]) for i in detail["issues"]] == [
        ("archived_position", gone["id"])
    ]
    # A real check-in draft does report the position without a row.
    _finalize(draft["id"])
    second = _create(D2)
    assert second["issues"] == []
    client.delete(f"/api/snapshots/{second['id']}/items/{kept['id']}")
    codes = [
        (i["code"], i["position_id"])
        for i in client.get(f"/api/snapshots/{second['id']}").json()["issues"]
    ]
    assert codes == [("missing_position", kept["id"])]
    assert newcomer


def test_final_snapshot_does_not_flag_archived_positions() -> None:
    gone = _position(name="Gone")
    draft = _create(D1)
    final = _finalize(draft["id"])
    client.patch(f"/api/positions/{gone['id']}", json={"is_active": False})
    assert client.get(f"/api/snapshots/{draft['id']}").json()["issues"] == final["issues"] == []


# --- reopening an older final ----------------------------------------------------------------


def test_reopen_older_final_while_later_finals_exist_then_edit_and_finalize() -> None:
    bank = _position()
    first = _create(D1)
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "100000"}])
    _finalize(first["id"])
    second = _create(D2)
    _upsert(second["id"], [{"position_id": bank["id"], "value_ccy": "100000"}])
    _finalize(second["id"])
    third = _create(D3)
    _finalize(third["id"])

    reopened = _reopen(first["id"])
    assert reopened["status"] == "draft"
    # While it is open, later finals skip it as "previous".
    assert client.get(f"/api/snapshots/{second['id']}").json()["previous_id"] is None
    detail = _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "150000"}])
    assert _by_position(detail)[bank["id"]]["value_base"] == "150000.0000"
    done = _finalize(first["id"])
    assert done["status"] == "final"
    assert client.get(f"/api/snapshots/{second['id']}").json()["previous_id"] == first["id"]


# --- FX on a reopened snapshot's date --------------------------------------------------------


def test_fx_put_on_a_reopened_snapshot_date_recomputes_it() -> None:
    usd = _position(name="Usd", ccy="USD")
    _put_rates(D1, USD="90")
    draft = _create(D1)
    _upsert(draft["id"], [{"position_id": usd["id"], "value_ccy": "10"}])
    _finalize(draft["id"])
    # Final: rates are frozen.
    response = client.put(f"/api/fx-rates/{D1}", json=[{"ccy": "USD", "rate_to_base": "95"}])
    assert response.status_code == 409
    _reopen(draft["id"])
    response = client.put(f"/api/fx-rates/{D1}", json=[{"ccy": "USD", "rate_to_base": "95"}])
    assert response.status_code == 200
    row = _by_position(client.get(f"/api/snapshots/{draft['id']}").json())[usd["id"]]
    assert row["fx_rate"] == "95.00000000"
    assert row["value_base"] == "950.0000"


# --- the one-draft race -----------------------------------------------------------------------


def test_one_draft_race_maps_to_409_through_the_unique_index(
    monkeypatch: pytest.MonkeyPatch, session: Session
) -> None:
    _position()
    _create(D1)
    # Simulate losing the race: the app-level check passes, the DB index still rejects.
    monkeypatch.setattr(checkin, "_other_draft_exists", lambda _session: False)
    response = client.post("/api/snapshots", json={"date": D2})
    assert response.status_code == 409
    assert "Another draft is already open" in response.json()["detail"]
    assert len(session.scalars(select(Snapshot)).all()) == 1
    assert session.scalars(select(SnapshotItem)).all()  # the first draft is intact
