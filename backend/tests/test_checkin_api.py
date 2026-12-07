"""Weekly check-in API tests on synthetic data against the test database."""

import datetime as dt
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.main import app
from app.models import (
    FxRate,
    Snapshot,
    SnapshotItem,
    SnapshotRevision,
)
from app.schemas.enums import AssetClass, FxSource, SnapshotSource, SnapshotStatus

client = TestClient(app)

D1 = "2026-01-03"
D2 = "2026-01-10"
D3 = "2026-01-17"


def _position(**overrides: object) -> dict:
    payload = {"name": "Main account", "asset_class": "bank_cash", "ccy": "RUB"} | overrides
    response = client.post("/api/positions", json=payload)
    assert response.status_code == 201, response.text
    return response.json()


def _share(name: str = "ACME @ Broker", ticker: str = "ACME", ccy: str = "USD") -> dict:
    instrument = client.post(
        "/api/instruments",
        json={"asset_class": "share", "ticker": ticker, "name": name, "ccy": ccy},
    )
    assert instrument.status_code == 201, instrument.text
    return _position(name=name, asset_class="share", ccy=ccy, instrument_id=instrument.json()["id"])


def _put_rates(date: str, **rates: str) -> None:
    body = [{"ccy": ccy, "rate_to_base": rate} for ccy, rate in rates.items()]
    response = client.put(f"/api/fx-rates/{date}", json=body)
    assert response.status_code == 200, response.text


def _create(date: str, **extra: object) -> dict:
    response = client.post("/api/snapshots", json={"date": date, **extra})
    assert response.status_code == 201, response.text
    return response.json()


def _upsert(snapshot_id: int, rows: list[dict]) -> dict:
    response = client.put(f"/api/snapshots/{snapshot_id}/items", json=rows)
    assert response.status_code == 200, response.text
    return response.json()


def _finalize(snapshot_id: int) -> dict:
    response = client.post(f"/api/snapshots/{snapshot_id}/finalize")
    assert response.status_code == 200, response.text
    return response.json()


def _by_position(detail: dict) -> dict[int, dict]:
    return {item["position_id"]: item for item in detail["items"]}


def _final_snapshot(date: str, balances: dict[int, str]) -> dict:
    """Draft -> fill bank_cash balances -> final. Rates must exist (RUB-only is fine)."""
    draft = _create(date)
    _upsert(draft["id"], [{"position_id": pid, "value_ccy": v} for pid, v in balances.items()])
    return _finalize(draft["id"])


# --- happy path ---------------------------------------------------------------------------


def test_full_check_in_cycle() -> None:
    bank = _position(name="Bank RUB")
    usd = _position(name="Bank USD", ccy="USD")
    share = _share()
    _put_rates(D1, USD="90.50")

    first = _create(D1, note="first")
    assert first["status"] == "draft"
    assert first["source"] == "app"
    assert first["note"] == "first"
    assert first["previous_id"] is None
    # Every active position got a zero row.
    assert set(_by_position(first)) == {bank["id"], usd["id"], share["id"]}
    assert all(Decimal(i["value_base"]) == 0 for i in first["items"])

    filled = _upsert(
        first["id"],
        [
            {"position_id": bank["id"], "value_ccy": "1000.50"},
            {"position_id": usd["id"], "value_ccy": "100"},
            {"position_id": share["id"], "qty": "3", "price": "10.3333"},
        ],
    )
    rows = _by_position(filled)
    assert rows[bank["id"]]["value_base"] == "1000.5000"
    assert rows[usd["id"]]["fx_rate"] == "90.50000000"
    assert rows[usd["id"]]["value_base"] == "9050.0000"
    assert rows[share["id"]]["value_ccy"] == "30.9999"
    assert rows[share["id"]]["value_base"] == "2805.4900"  # 30.9999 * 90.5 = 2805.49095

    # Changing the rate recomputes the draft in the same call.
    rates = client.put(f"/api/fx-rates/{D1}", json=[{"ccy": "USD", "rate_to_base": "100"}])
    assert rates.status_code == 200
    assert [(r["ccy"], r["source"]) for r in rates.json()] == [("USD", "manual")]
    detail = client.get(f"/api/snapshots/{first['id']}").json()
    rows = _by_position(detail)
    assert rows[usd["id"]]["value_base"] == "10000.0000"
    assert rows[share["id"]]["value_base"] == "3099.9900"

    final = _finalize(first["id"])
    assert final["status"] == "final"

    reopened = client.post(f"/api/snapshots/{first['id']}/reopen", json={"reason": "typo"})
    assert reopened.status_code == 200
    assert reopened.json()["status"] == "draft"

    # Edit and finalize again.
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "2000"}])
    again = _finalize(first["id"])
    assert _by_position(again)[bank["id"]]["value_ccy"] == "2000.0000"


def test_finalize_sets_finalized_at_and_reopen_clears_it(session: Session) -> None:
    bank = _position()
    draft = _create(D1)
    assert session.get(Snapshot, draft["id"]).finalized_at is None
    _upsert(draft["id"], [{"position_id": bank["id"], "value_ccy": "5"}])
    _finalize(draft["id"])
    session.expire_all()
    assert session.get(Snapshot, draft["id"]).finalized_at is not None
    client.post(f"/api/snapshots/{draft['id']}/reopen", json={"reason": "x"})
    session.expire_all()
    assert session.get(Snapshot, draft["id"]).finalized_at is None


def test_reopen_logs_items_before_as_strings(session: Session) -> None:
    bank = _position()
    share = _share()
    _put_rates(D1, USD="90")
    draft = _create(D1)
    _upsert(
        draft["id"],
        [
            {"position_id": bank["id"], "value_ccy": "1234.5"},
            {"position_id": share["id"], "qty": "2.5", "price": "10"},
        ],
    )
    _finalize(draft["id"])
    response = client.post(f"/api/snapshots/{draft['id']}/reopen", json={"reason": "wrong price"})
    assert response.status_code == 200
    # Edit after reopening: the log must keep the old values.
    _upsert(draft["id"], [{"position_id": bank["id"], "value_ccy": "1"}])

    revision = session.scalars(select(SnapshotRevision)).one()
    assert revision.snapshot_id == draft["id"]
    assert revision.reason == "wrong price"
    assert revision.reopened_at is not None
    by_position = {row["position_id"]: row for row in revision.items_before}
    assert by_position[bank["id"]]["value_ccy"] == "1234.5000"
    assert by_position[bank["id"]]["qty"] is None
    assert by_position[share["id"]]["qty"] == "2.50000000"
    assert by_position[share["id"]]["value_base"] == "2250.0000"
    assert by_position[share["id"]]["asset_class"] == "share"
    assert all(
        isinstance(v, str) or v is None
        for r in revision.items_before
        for v in r.values()
        if not isinstance(v, int)
    )


# --- creating a draft ---------------------------------------------------------------------


def test_create_copies_latest_final_and_adds_new_positions_at_zero() -> None:
    old = _position(name="Old")
    share = _share()
    _put_rates(D1, USD="90")
    first = _create(D1)
    _upsert(
        first["id"],
        [
            {"position_id": old["id"], "value_ccy": "500"},
            {"position_id": share["id"], "qty": "4", "price": "12.5"},
        ],
    )
    _finalize(first["id"])

    new_bank = _position(name="New")
    new_share = _share(name="NEWCO @ Broker", ticker="NEWCO")
    second = _create(D2)
    rows = _by_position(second)
    assert rows[old["id"]]["value_ccy"] == "500.0000"
    assert rows[share["id"]]["qty"] == "4.00000000"
    assert rows[share["id"]]["price"] == "12.50000000"
    assert rows[new_bank["id"]]["value_ccy"] == "0.0000"
    assert rows[new_share["id"]]["qty"] == "0.00000000"
    assert rows[new_share["id"]]["price"] == "0.00000000"
    assert second["previous_id"] == first["id"]
    assert second["source"] == "app"


def test_create_skips_archived_positions() -> None:
    kept = _position(name="Kept")
    gone = _position(name="Gone")
    first = _create(D1)
    _upsert(first["id"], [{"position_id": gone["id"], "value_ccy": "7"}])
    _finalize(first["id"])
    assert (
        client.patch(f"/api/positions/{gone['id']}", json={"is_active": False}).status_code == 200
    )
    second = _create(D2)
    assert set(_by_position(second)) == {kept["id"]}


def test_create_copies_latest_rates_as_manual_unless_present(session: Session) -> None:
    _position(name="Usd", ccy="USD")
    _put_rates(D1, USD="90", EUR="100")
    first = _create(D1)
    _finalize(first["id"])

    second = _create(D2)
    stored = {r["ccy"]: r for r in client.get("/api/fx-rates", params={"date": D2}).json()}
    assert set(stored) == {"USD", "EUR"}
    assert stored["USD"]["rate_to_base"] == "90.00000000"
    assert stored["USD"]["source"] == "manual"
    _finalize(second["id"])

    # Rates that already exist for the date win over the copy.
    _put_rates(D3, USD="95")
    _create(D3)
    third = {
        r["ccy"]: r["rate_to_base"] for r in client.get("/api/fx-rates", params={"date": D3}).json()
    }
    assert third["USD"] == "95.00000000"
    assert third["EUR"] == "100.00000000"  # missing currencies are still filled in


def test_create_prefers_latest_final_with_positions_over_legacy(session: Session) -> None:
    bank = _position()
    first = _create(D1)
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "500"}])
    _finalize(first["id"])
    legacy = Snapshot(
        date=dt.date.fromisoformat(D2),
        status=SnapshotStatus.FINAL,
        source=SnapshotSource.LEGACY_IMPORT,
    )
    session.add(legacy)
    session.flush()
    session.add(
        SnapshotItem(
            snapshot_id=legacy.id,
            position_id=None,
            asset_class=AssetClass.CASH,
            ccy="RUB",
            fx_rate=Decimal(1),
            value_ccy=Decimal(999),
            value_base=Decimal(999),
        )
    )
    session.commit()
    draft = _create(D3)
    # Values come from the older snapshot with positions, not the newer legacy one.
    assert _by_position(draft)[bank["id"]]["value_ccy"] == "500.0000"
    assert draft["previous_id"] == legacy.id


def test_create_conflicts() -> None:
    bank = _position()
    first = _create(D1)
    # Another draft exists (also same date).
    assert client.post("/api/snapshots", json={"date": D1}).status_code == 409
    assert client.post("/api/snapshots", json={"date": D2}).status_code == 409
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "1"}])
    _finalize(first["id"])
    # Same date as a final snapshot, and a date before it.
    assert client.post("/api/snapshots", json={"date": D1}).status_code == 409
    assert client.post("/api/snapshots", json={"date": "2025-12-27"}).status_code == 409
    assert client.post("/api/snapshots", json={"date": D2}).status_code == 201


def test_create_without_fx_rate_is_422_and_leaves_nothing() -> None:
    _position(name="Usd", ccy="USD")
    response = client.post("/api/snapshots", json={"date": D1})
    assert response.status_code == 422
    assert "USD" in response.json()["detail"]
    assert client.get("/api/snapshots").json() == []


def test_create_rolls_back_cleanly_after_a_failure() -> None:
    _position(name="Usd", ccy="USD")
    assert client.post("/api/snapshots", json={"date": D1}).status_code == 422
    _put_rates(D1, USD="90")
    assert client.post("/api/snapshots", json={"date": D1}).status_code == 201


def test_one_draft_is_enforced_by_the_database(session: Session) -> None:
    session.add(
        Snapshot(date=dt.date(2026, 1, 3), status=SnapshotStatus.DRAFT, source=SnapshotSource.APP)
    )
    session.commit()
    session.add(
        Snapshot(date=dt.date(2026, 1, 10), status=SnapshotStatus.DRAFT, source=SnapshotSource.APP)
    )
    with pytest.raises(IntegrityError):
        session.commit()
    session.rollback()
    # Final snapshots are not limited.
    session.add(
        Snapshot(date=dt.date(2026, 1, 10), status=SnapshotStatus.FINAL, source=SnapshotSource.APP)
    )
    session.add(
        Snapshot(date=dt.date(2026, 1, 17), status=SnapshotStatus.FINAL, source=SnapshotSource.APP)
    )
    session.commit()


# --- discard ------------------------------------------------------------------------------


def test_discard_draft_removes_it_and_its_items(session: Session) -> None:
    _position()
    draft = _create(D1)
    assert client.delete(f"/api/snapshots/{draft['id']}").status_code == 204
    assert client.get(f"/api/snapshots/{draft['id']}").status_code == 404
    assert session.scalars(select(SnapshotItem)).all() == []
    # A new draft can be started right away.
    assert client.post("/api/snapshots", json={"date": D1}).status_code == 201


def test_discard_unknown_is_404() -> None:
    assert client.delete("/api/snapshots/999").status_code == 404


def _legacy(session: Session, date: str, value: str) -> int:
    snapshot = Snapshot(
        date=dt.date.fromisoformat(date),
        status=SnapshotStatus.FINAL,
        source=SnapshotSource.LEGACY_IMPORT,
    )
    session.add(snapshot)
    session.flush()
    session.add(
        SnapshotItem(
            snapshot_id=snapshot.id,
            position_id=None,
            asset_class=AssetClass.CASH,
            ccy="RUB",
            fx_rate=Decimal(1),
            value_ccy=Decimal(value),
            value_base=Decimal(value),
        )
    )
    session.commit()
    return snapshot.id


def test_delete_final_removes_it_with_items_and_revisions(session: Session) -> None:
    bank = _position()
    first = _create(D1)
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "100"}])
    _finalize(first["id"])
    second = _create(D2)
    _upsert(second["id"], [{"position_id": bank["id"], "value_ccy": "200"}])
    _finalize(second["id"])
    third = _create(D3)
    _upsert(third["id"], [{"position_id": bank["id"], "value_ccy": "300"}])
    _finalize(third["id"])
    # The middle week was reopened and finalized again: it has a revision.
    client.post(f"/api/snapshots/{second['id']}/reopen", json={"reason": "fix"})
    _finalize(second["id"])
    assert session.scalars(select(SnapshotRevision)).all() != []
    assert client.get(f"/api/snapshots/{third['id']}").json()["previous_id"] == second["id"]

    session.add(
        FxRate(
            date=dt.date.fromisoformat(D2),
            ccy="USD",
            rate_to_base=Decimal(90),
            source=FxSource.MANUAL,
        )
    )
    session.commit()

    assert client.delete(f"/api/snapshots/{second['id']}").status_code == 204

    assert client.get(f"/api/snapshots/{second['id']}").status_code == 404
    listed = [s["id"] for s in client.get("/api/snapshots").json()]
    assert second["id"] not in listed
    assert first["id"] in listed and third["id"] in listed
    session.expire_all()
    assert session.scalars(select(SnapshotRevision)).all() == []
    second_items = select(SnapshotItem).where(SnapshotItem.snapshot_id == second["id"])
    assert session.scalars(second_items).all() == []
    assert len(session.scalars(select(SnapshotItem)).all()) == 2  # neighbours untouched
    third_after = client.get(f"/api/snapshots/{third['id']}").json()
    assert third_after["previous_id"] == first["id"]
    assert Decimal(third_after["totals"]["net_worth_base"]) == Decimal(300)
    # FX rates for the deleted date stay.
    assert session.scalars(select(FxRate).where(FxRate.date == dt.date.fromisoformat(D2))).all()
    for url in ("by-asset-class", "invest-portfolio", "invest-by-asset"):
        assert client.get(f"/api/history/{url}").status_code == 200


def test_delete_legacy_final_snapshot(session: Session) -> None:
    legacy_id = _legacy(session, D1, "999")
    assert client.delete(f"/api/snapshots/{legacy_id}").status_code == 204
    assert client.get(f"/api/snapshots/{legacy_id}").status_code == 404
    session.expire_all()
    assert session.scalars(select(SnapshotItem)).all() == []


def test_delete_final_while_another_week_has_an_open_draft() -> None:
    bank = _position()
    first = _create(D1)
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "1"}])
    _finalize(first["id"])
    draft = _create(D2)
    assert client.delete(f"/api/snapshots/{first['id']}").status_code == 204
    assert client.get(f"/api/snapshots/{draft['id']}").status_code == 200
    assert client.get(f"/api/snapshots/{draft['id']}").json()["previous_id"] is None


# --- upserting rows -----------------------------------------------------------------------


def test_upsert_field_rules_per_class() -> None:
    bank = _position()
    share = _share()
    _put_rates(D1, USD="90")
    draft = _create(D1)
    url = f"/api/snapshots/{draft['id']}/items"
    bad_rows = [
        {"position_id": bank["id"]},  # balance missing
        {"position_id": bank["id"], "qty": "1", "price": "1"},  # qty/price on a balance
        {"position_id": bank["id"], "value_ccy": "1", "qty": "1"},
        {"position_id": share["id"], "value_ccy": "1"},  # value on a security
        {"position_id": share["id"], "qty": "1"},  # price missing
        {"position_id": share["id"], "price": "1"},  # qty missing
        {"position_id": share["id"], "qty": "1", "price": "1", "value_ccy": "1"},
        {"position_id": share["id"], "qty": "-1", "price": "1"},
        {"position_id": share["id"], "qty": "1", "price": "-1"},
    ]
    for row in bad_rows:
        assert client.put(url, json=[row]).status_code == 422, row


def test_upsert_liability_must_not_be_positive() -> None:
    debt = _position(name="Credit card", asset_class="liability")
    draft = _create(D1)
    url = f"/api/snapshots/{draft['id']}/items"
    response = client.put(url, json=[{"position_id": debt["id"], "value_ccy": "100"}])
    assert response.status_code == 422
    assert "liability" in response.json()["detail"].lower()
    for value in ("-250000.55", "0"):
        assert (
            client.put(url, json=[{"position_id": debt["id"], "value_ccy": value}]).status_code
            == 200
        )


def test_upsert_overdrawn_bank_account_is_allowed_with_an_issue() -> None:
    bank = _position(name="Card")
    draft = _create(D1)
    detail = _upsert(draft["id"], [{"position_id": bank["id"], "value_ccy": "-50"}])
    assert [(i["code"], i["position_id"]) for i in detail["issues"]] == [
        ("negative_balance", bank["id"])
    ]


def test_upsert_unknown_position_duplicates_and_final() -> None:
    bank = _position()
    draft = _create(D1)
    url = f"/api/snapshots/{draft['id']}/items"
    assert client.put(url, json=[{"position_id": 999, "value_ccy": "1"}]).status_code == 422
    duplicated = [{"position_id": bank["id"], "value_ccy": "1"}] * 2
    assert client.put(url, json=duplicated).status_code == 422
    assert client.put(url, json=[]).status_code == 422
    _upsert(draft["id"], [{"position_id": bank["id"], "value_ccy": "1"}])
    _finalize(draft["id"])
    assert client.put(url, json=[{"position_id": bank["id"], "value_ccy": "2"}]).status_code == 409
    assert (
        client.put(
            "/api/snapshots/999/items", json=[{"position_id": 1, "value_ccy": "1"}]
        ).status_code
        == 404
    )


def test_upsert_is_all_or_nothing() -> None:
    bank = _position()
    debt = _position(name="Debt", asset_class="liability")
    draft = _create(D1)
    response = client.put(
        f"/api/snapshots/{draft['id']}/items",
        json=[
            {"position_id": bank["id"], "value_ccy": "500"},
            {"position_id": debt["id"], "value_ccy": "10"},
        ],
    )
    assert response.status_code == 422
    detail = client.get(f"/api/snapshots/{draft['id']}").json()
    assert _by_position(detail)[bank["id"]]["value_ccy"] == "0.0000"


def test_upsert_missing_fx_rate_is_422_never_one() -> None:
    bank = _position()
    draft = _create(D1)
    eur = _position(name="Euro account", ccy="EUR")
    response = client.put(
        f"/api/snapshots/{draft['id']}/items", json=[{"position_id": eur["id"], "value_ccy": "10"}]
    )
    assert response.status_code == 422
    assert "EUR" in response.json()["detail"]
    assert bank  # silence unused


def test_upsert_rounds_value_base_half_up_to_the_kopeck() -> None:
    usd = _position(name="Usd", ccy="USD")
    _put_rates(D1, USD="90.5")
    draft = _create(D1)
    detail = _upsert(draft["id"], [{"position_id": usd["id"], "value_ccy": "0.01"}])
    assert _by_position(detail)[usd["id"]]["value_base"] == "0.9100"  # 0.905 -> 0.91
    detail = _upsert(draft["id"], [{"position_id": usd["id"], "value_ccy": "0.03"}])
    assert _by_position(detail)[usd["id"]]["value_base"] == "2.7200"  # 2.715 -> 2.72


def test_upsert_on_archived_position_is_allowed_and_flagged() -> None:
    bank = _position()
    draft = _create(D1)
    client.patch(f"/api/positions/{bank['id']}", json={"is_active": False})
    detail = _upsert(draft["id"], [{"position_id": bank["id"], "value_ccy": "5"}])
    assert [(i["code"], i["position_id"]) for i in detail["issues"]] == [
        ("archived_position", bank["id"])
    ]


def test_upsert_adds_a_missing_row_and_clears_the_missing_position_issue() -> None:
    first = _position(name="First")
    draft = _create(D1)
    second = _position(name="Second")  # created after the draft: no row yet
    detail = client.get(f"/api/snapshots/{draft['id']}").json()
    assert [(i["code"], i["position_id"]) for i in detail["issues"]] == [
        ("missing_position", second["id"])
    ]
    detail = _upsert(draft["id"], [{"position_id": second["id"], "value_ccy": "5"}])
    assert detail["issues"] == []
    assert len(detail["items"]) == 2
    assert first


# --- deleting a row -----------------------------------------------------------------------


def test_delete_item() -> None:
    bank = _position(name="A")
    other = _position(name="B")
    draft = _create(D1)
    response = client.delete(f"/api/snapshots/{draft['id']}/items/{bank['id']}")
    assert response.status_code == 200
    assert set(_by_position(response.json())) == {other["id"]}
    assert [i["code"] for i in response.json()["issues"]] == ["missing_position"]
    assert client.delete(f"/api/snapshots/{draft['id']}/items/{bank['id']}").status_code == 404


def test_delete_item_on_final_is_409() -> None:
    bank = _position()
    draft = _create(D1)
    _finalize(draft["id"])
    assert client.delete(f"/api/snapshots/{draft['id']}/items/{bank['id']}").status_code == 409


# --- finalize / reopen --------------------------------------------------------------------


def test_finalize_twice_and_unknown() -> None:
    _position()
    draft = _create(D1)
    _finalize(draft["id"])
    assert client.post(f"/api/snapshots/{draft['id']}/finalize").status_code == 409
    assert client.post("/api/snapshots/999/finalize").status_code == 404


def test_finalize_is_not_blocked_by_issues() -> None:
    bank = _position()
    draft = _create(D1)
    _upsert(draft["id"], [{"position_id": bank["id"], "value_ccy": "-1"}])
    assert _finalize(draft["id"])["issues"][0]["code"] == "negative_balance"


def test_reopen_conflicts() -> None:
    bank = _position()
    first = _create(D1)
    reopen = f"/api/snapshots/{first['id']}/reopen"
    assert client.post(reopen, json={"reason": "x"}).status_code == 409  # a draft
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "1"}])
    _finalize(first["id"])
    second = _create(D2)
    assert client.post(reopen, json={"reason": "x"}).status_code == 409  # another draft exists
    client.delete(f"/api/snapshots/{second['id']}")
    assert client.post(reopen, json={"reason": ""}).status_code == 422  # reason required
    assert client.post(reopen, json={"reason": "ok"}).status_code == 200
    assert client.post("/api/snapshots/999/reopen", json={"reason": "x"}).status_code == 404


def test_reopen_legacy_per_class_snapshot_is_409(session: Session) -> None:
    legacy = Snapshot(
        date=dt.date(2025, 1, 1), status=SnapshotStatus.FINAL, source=SnapshotSource.LEGACY_IMPORT
    )
    session.add(legacy)
    session.flush()
    session.add(
        SnapshotItem(
            snapshot_id=legacy.id,
            position_id=None,
            asset_class=AssetClass.CASH,
            ccy="RUB",
            fx_rate=Decimal(1),
            value_ccy=Decimal(1),
            value_base=Decimal(1),
        )
    )
    session.commit()
    response = client.post(f"/api/snapshots/{legacy.id}/reopen", json={"reason": "x"})
    assert response.status_code == 409
    assert session.scalars(select(SnapshotRevision)).all() == []


# --- FX rates -----------------------------------------------------------------------------


def test_fx_get_is_exact_date_without_base() -> None:
    _put_rates(D1, USD="90", EUR="100")
    _put_rates(D2, USD="91")
    rows = client.get("/api/fx-rates", params={"date": D1}).json()
    assert [(r["ccy"], r["rate_to_base"], r["source"], r["date"]) for r in rows] == [
        ("EUR", "100.00000000", "manual", D1),
        ("USD", "90.00000000", "manual", D1),
    ]
    assert client.get("/api/fx-rates", params={"date": "2030-01-01"}).json() == []


def test_fx_get_hides_a_stored_base_row(session: Session) -> None:
    session.add(
        FxRate(date=dt.date(2026, 1, 3), ccy="RUB", rate_to_base=Decimal(1), source=FxSource.CBR)
    )
    session.commit()
    assert client.get("/api/fx-rates", params={"date": D1}).json() == []


def test_fx_put_validation() -> None:
    assert (
        client.put(f"/api/fx-rates/{D1}", json=[{"ccy": "RUB", "rate_to_base": "1"}]).status_code
        == 422
    )
    assert (
        client.put(f"/api/fx-rates/{D1}", json=[{"ccy": "XXX", "rate_to_base": "1"}]).status_code
        == 422
    )
    dup = [{"ccy": "USD", "rate_to_base": "1"}] * 2
    assert client.put(f"/api/fx-rates/{D1}", json=dup).status_code == 422
    assert (
        client.put(f"/api/fx-rates/{D1}", json=[{"ccy": "USD", "rate_to_base": "0"}]).status_code
        == 422
    )
    assert client.put(f"/api/fx-rates/{D1}", json=[]).status_code == 422
    # Nothing was stored by the failed calls (not even the valid half of a mixed request).
    mixed = [{"ccy": "USD", "rate_to_base": "90"}, {"ccy": "RUB", "rate_to_base": "1"}]
    assert client.put(f"/api/fx-rates/{D1}", json=mixed).status_code == 422
    assert client.get("/api/fx-rates", params={"date": D1}).json() == []


def test_fx_put_on_final_snapshot_date_is_409() -> None:
    _position()
    draft = _create(D1)
    _finalize(draft["id"])
    response = client.put(f"/api/fx-rates/{D1}", json=[{"ccy": "USD", "rate_to_base": "90"}])
    assert response.status_code == 409
    assert client.get("/api/fx-rates", params={"date": D1}).json() == []


def test_fx_put_only_recomputes_the_draft_on_that_date_and_changed_currencies() -> None:
    bank = _position()
    usd = _position(name="Usd", ccy="USD")
    eur = _position(name="Eur", ccy="EUR")
    _put_rates(D1, USD="90", EUR="100")
    draft = _create(D1)
    _upsert(
        draft["id"],
        [
            {"position_id": bank["id"], "value_ccy": "10"},
            {"position_id": usd["id"], "value_ccy": "1"},
            {"position_id": eur["id"], "value_ccy": "1"},
        ],
    )
    _put_rates(D2, USD="1")  # another date: no effect
    _put_rates(D1, USD="95.25")
    rows = _by_position(client.get(f"/api/snapshots/{draft['id']}").json())
    assert rows[usd["id"]]["value_base"] == "95.2500"
    assert rows[eur["id"]]["value_base"] == "100.0000"
    assert rows[bank["id"]]["value_base"] == "10.0000"


def test_fx_put_that_overflows_a_draft_row_is_422_and_changes_nothing() -> None:
    usd = _position(name="Usd", ccy="USD")
    _put_rates(D1, USD="1")
    draft = _create(D1)
    _upsert(draft["id"], [{"position_id": usd["id"], "value_ccy": "9000000000000000"}])
    response = client.put(f"/api/fx-rates/{D1}", json=[{"ccy": "USD", "rate_to_base": "100"}])
    assert response.status_code == 422
    stored = client.get("/api/fx-rates", params={"date": D1}).json()
    assert stored[0]["rate_to_base"] == "1.00000000"
    row = _by_position(client.get(f"/api/snapshots/{draft['id']}").json())[usd["id"]]
    assert row["fx_rate"] == "1.00000000"
    assert row["value_base"] == "9000000000000000.0000"


def test_upsert_value_base_overflow_is_422() -> None:
    usd = _position(name="Usd", ccy="USD")
    _put_rates(D1, USD="90")
    draft = _create(D1)
    response = client.put(
        f"/api/snapshots/{draft['id']}/items",
        json=[{"position_id": usd["id"], "value_ccy": "9000000000000000"}],
    )
    assert response.status_code == 422


# --- issues on read -----------------------------------------------------------------------


def test_large_change_and_previous_id_across_snapshots() -> None:
    big = _position(name="Big")
    small = _position(name="Small")
    first = _create(D1)
    _upsert(
        first["id"],
        [
            {"position_id": big["id"], "value_ccy": "100000"},
            {"position_id": small["id"], "value_ccy": "100"},
        ],
    )
    _finalize(first["id"])
    second = _create(D2)
    detail = _upsert(
        second["id"],
        [
            {"position_id": big["id"], "value_ccy": "130000"},
            {"position_id": small["id"], "value_ccy": "900"},  # +800%, but tiny
        ],
    )
    assert detail["previous_id"] == first["id"]
    assert [(i["code"], i["position_id"]) for i in detail["issues"]] == [
        ("large_change", big["id"])
    ]
    assert "Big" in detail["issues"][0]["message"]
    assert client.get(f"/api/snapshots/{first['id']}").json()["previous_id"] is None
    assert client.get(f"/api/snapshots/{first['id']}").json()["issues"] == []


def test_issues_are_computed_for_final_snapshots_but_missing_position_is_draft_only() -> None:
    bank = _position()
    first = _create(D1)
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "-5"}])
    client.delete(f"/api/snapshots/{first['id']}/items/{bank['id']}")
    other = _position(name="Other")
    detail = client.get(f"/api/snapshots/{first['id']}").json()
    assert {i["code"] for i in detail["issues"]} == {"missing_position"}
    assert other
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "-5"}])
    _upsert(first["id"], [{"position_id": other["id"], "value_ccy": "0"}])
    final = _finalize(first["id"])
    assert [i["code"] for i in final["issues"]] == ["negative_balance"]


def test_liability_growth_is_a_large_change_but_not_a_negative_balance() -> None:
    debt = _position(name="Loan", asset_class="liability")
    first = _create(D1)
    _upsert(first["id"], [{"position_id": debt["id"], "value_ccy": "-100000"}])
    _finalize(first["id"])
    second = _create(D2)
    detail = _upsert(second["id"], [{"position_id": debt["id"], "value_ccy": "-150000"}])
    assert [i["code"] for i in detail["issues"]] == ["large_change"]


def test_previous_id_skips_drafts_and_later_snapshots() -> None:
    bank = _position()
    first = _create(D1)
    _finalize(first["id"])
    second = _create(D2)
    assert second["previous_id"] == first["id"]
    _finalize(second["id"])
    reopened = client.post(f"/api/snapshots/{first['id']}/reopen", json={"reason": "x"})
    assert reopened.json()["previous_id"] is None
    assert bank


# --- reclassifying positions ---------------------------------------------------------------


def test_reclassify_position_consistency_with_instrument() -> None:
    share = _share()
    bank = _position(name="Plain")
    url = f"/api/positions/{share['id']}"
    # Security class -> non-security class while keeping the instrument.
    assert client.patch(url, json={"asset_class": "bank_cash"}).status_code == 422
    # Non-security -> security without an instrument.
    assert (
        client.patch(f"/api/positions/{bank['id']}", json={"asset_class": "fund"}).status_code
        == 422
    )
    # Non-security -> security with a matching instrument in one go is allowed.
    fund_instrument = client.post(
        "/api/instruments",
        json={"asset_class": "fund", "ticker": "FND", "name": "Fund", "ccy": "RUB"},
    ).json()
    ok = client.patch(
        f"/api/positions/{bank['id']}",
        json={"asset_class": "fund", "instrument_id": fund_instrument["id"]},
    )
    assert ok.status_code == 200
    assert ok.json()["asset_class"] == "fund"
    # Security -> security needs the instrument to follow.
    assert client.patch(url, json={"asset_class": "fund"}).status_code == 422
    usd_fund = client.post(
        "/api/instruments",
        json={"asset_class": "fund", "ticker": "UFND", "name": "USD fund", "ccy": "USD"},
    ).json()
    moved = client.patch(url, json={"asset_class": "fund", "instrument_id": usd_fund["id"]})
    assert moved.status_code == 200
    assert moved.json()["asset_class"] == "fund"
    # Non-security -> non-security is fine.
    plain = _position(name="Another")
    reclass = client.patch(f"/api/positions/{plain['id']}", json={"asset_class": "deposit"})
    assert reclass.status_code == 200


def test_reclassify_keeps_the_class_of_past_snapshot_items() -> None:
    bank = _position(name="Savings")
    first = _create(D1)
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "10"}])
    _finalize(first["id"])
    assert (
        client.patch(f"/api/positions/{bank['id']}", json={"asset_class": "deposit"}).status_code
        == 200
    )
    past = _by_position(client.get(f"/api/snapshots/{first['id']}").json())
    assert past[bank["id"]]["asset_class"] == "bank_cash"
    second = _create(D2)
    assert _by_position(second)[bank["id"]]["asset_class"] == "deposit"
    assert [pos["id"] for pos in client.get("/api/positions").json()] == [bank["id"]]


def test_reclassify_to_liability_does_not_copy_a_positive_balance() -> None:
    owed = _position(name="Someone")
    first = _create(D1)
    _upsert(first["id"], [{"position_id": owed["id"], "value_ccy": "100"}])
    _finalize(first["id"])
    client.patch(f"/api/positions/{owed['id']}", json={"asset_class": "liability"})
    second = _create(D2)
    assert _by_position(second)[owed["id"]]["value_ccy"] == "0.0000"


def test_small_coin_price_keeps_eight_places() -> None:
    """A crypto price below a kopeck must round-trip exactly (Price has 8 places)."""
    from app.schemas.snapshot import SnapshotItemInput

    row = SnapshotItemInput(position_id=1, qty="1000000", price="0.00001234")
    assert row.model_dump(mode="json")["price"] == "0.00001234"
