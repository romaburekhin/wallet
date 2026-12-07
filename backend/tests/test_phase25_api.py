"""Phase 2.5 API tests: CBR rates, instrument / position currency edits, per-class history.

Synthetic data only. The CBR is always a fake (see `fx_provider` in conftest).
"""

import datetime as dt
from decimal import Decimal

from fastapi.testclient import TestClient
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.db import engine
from app.models import FxRate, Snapshot, SnapshotItem
from app.providers.cbr import CbrUnavailable
from app.schemas.enums import AssetClass, FxSource, SnapshotSource, SnapshotStatus
from app.services import history
from tests.conftest import FakeFxProvider
from tests.test_checkin_api import (
    D1,
    D2,
    _by_position,
    _create,
    _finalize,
    _position,
    _put_rates,
    _share,
    _upsert,
)

from app.main import app  # isort: skip

client = TestClient(app)
D = Decimal

NON_BASE = ["CAD", "CHF", "CNY", "EUR", "GBP", "RSD", "USD"]
CBR_RATES = {
    "USD": D("80.5"),
    "EUR": D("90.25"),
    "CNY": D("11.1"),
    "GBP": D("100"),
    "CHF": D("95"),
    "CAD": D("58"),
    "RSD": D("0.77"),
}


def _stored(date: str) -> dict[str, dict]:
    return {r["ccy"]: r for r in client.get("/api/fx-rates", params={"date": date}).json()}


# --- create_snapshot: CBR rates -----------------------------------------------------------


def test_create_fetches_missing_rates_from_cbr_and_keeps_stored_ones(
    fx_provider: FakeFxProvider,
) -> None:
    fx_provider.error = None
    fx_provider.rates = dict(CBR_RATES)
    _put_rates(D1, USD="91")
    _create(D1)
    stored = _stored(D1)
    assert stored["USD"]["rate_to_base"] == "91.00000000"
    assert stored["USD"]["source"] == "manual"
    assert stored["EUR"]["rate_to_base"] == "90.25000000"
    assert stored["EUR"]["source"] == "cbr"
    assert stored["RSD"]["rate_to_base"] == "0.77000000"
    assert set(stored) == set(NON_BASE)
    # Only the missing currencies were requested.
    assert fx_provider.calls == [(dt.date(2026, 1, 3), [c for c in NON_BASE if c != "USD"])]


def test_create_does_not_call_cbr_when_all_rates_exist(fx_provider: FakeFxProvider) -> None:
    fx_provider.error = None
    fx_provider.rates = dict(CBR_RATES)
    _put_rates(D1, **{ccy: "1" for ccy in NON_BASE})
    _create(D1)
    assert fx_provider.calls == []


def test_create_falls_back_to_latest_rates_when_cbr_is_down(fx_provider: FakeFxProvider) -> None:
    _position(name="Usd", ccy="USD")
    _put_rates(D1, USD="90")
    _finalize(_create(D1)["id"])
    _create(D2)
    stored = _stored(D2)
    assert stored["USD"]["rate_to_base"] == "90.00000000"
    assert stored["USD"]["source"] == "manual"
    assert len(fx_provider.calls) == 2


def test_create_uses_cbr_for_what_it_has_and_copies_the_rest(
    fx_provider: FakeFxProvider,
) -> None:
    _put_rates(D1, CNY="11", USD="90")
    _finalize(_create(D1)["id"])
    fx_provider.error = None
    fx_provider.rates = {k: v for k, v in CBR_RATES.items() if k != "CNY"}
    fx_provider.calls.clear()
    _create(D2)
    assert len(fx_provider.calls) == 1  # one request, no retry for the rest
    stored = _stored(D2)
    assert stored["USD"]["source"] == "cbr"
    assert stored["USD"]["rate_to_base"] == "80.50000000"
    assert stored["CNY"]["source"] == "manual"  # copied from D1
    assert stored["CNY"]["rate_to_base"] == "11.00000000"


def test_create_with_cbr_down_and_no_history_still_succeeds(fx_provider: FakeFxProvider) -> None:
    fx_provider.error = CbrUnavailable("CBR request failed: timeout")
    created = client.post("/api/snapshots", json={"date": D1})
    assert created.status_code == 201
    assert _stored(D1) == {}


# --- refresh ------------------------------------------------------------------------------


def test_refresh_overwrites_with_cbr_and_recomputes_the_draft(fx_provider: FakeFxProvider) -> None:
    usd = _position(name="Bank USD", ccy="USD")
    _put_rates(D1, USD="90", EUR="100")
    draft = _create(D1)
    _upsert(draft["id"], [{"position_id": usd["id"], "value_ccy": "10"}])
    fx_provider.error = None
    fx_provider.rates = dict(CBR_RATES)

    response = client.post(f"/api/fx-rates/{D1}/refresh")
    assert response.status_code == 200, response.text
    body = {r["ccy"]: r for r in response.json()}
    assert set(body) == set(NON_BASE)
    assert all(r["source"] == "cbr" and r["date"] == D1 for r in body.values())
    assert body["USD"]["rate_to_base"] == "80.50000000"
    assert fx_provider.calls[-1] == (dt.date(2026, 1, 3), NON_BASE)

    row = _by_position(client.get(f"/api/snapshots/{draft['id']}").json())[usd["id"]]
    assert row["fx_rate"] == "80.50000000"
    assert row["value_base"] == "805.0000"


def test_refresh_without_a_snapshot_just_stores_rates(fx_provider: FakeFxProvider) -> None:
    fx_provider.error = None
    fx_provider.rates = dict(CBR_RATES)
    assert client.post(f"/api/fx-rates/{D1}/refresh").status_code == 200
    assert set(_stored(D1)) == set(NON_BASE)


def test_refresh_is_all_or_nothing_when_cbr_fails(fx_provider: FakeFxProvider) -> None:
    _put_rates(D1, USD="90")
    fx_provider.error = CbrUnavailable("CBR request failed: timeout")
    response = client.post(f"/api/fx-rates/{D1}/refresh")
    assert response.status_code == 502
    assert "CBR" in response.json()["detail"]
    assert _stored(D1)["USD"]["rate_to_base"] == "90.00000000"
    assert _stored(D1)["USD"]["source"] == "manual"


def test_refresh_with_a_currency_missing_at_cbr_is_502_and_changes_nothing(
    fx_provider: FakeFxProvider,
) -> None:
    _put_rates(D1, USD="90")
    fx_provider.error = None
    fx_provider.rates = {k: v for k, v in CBR_RATES.items() if k != "CHF"}
    response = client.post(f"/api/fx-rates/{D1}/refresh")
    assert response.status_code == 502
    assert "CHF" in response.json()["detail"]
    assert list(_stored(D1)) == ["USD"]
    assert _stored(D1)["USD"]["rate_to_base"] == "90.00000000"


def test_refresh_on_a_final_snapshot_date_is_409_without_calling_cbr(
    fx_provider: FakeFxProvider,
) -> None:
    _finalize(_create(D1)["id"])
    fx_provider.error = None
    fx_provider.rates = dict(CBR_RATES)
    fx_provider.calls.clear()
    assert client.post(f"/api/fx-rates/{D1}/refresh").status_code == 409
    assert fx_provider.calls == []


# --- PATCH instrument ---------------------------------------------------------------------


def _instrument_of(position: dict) -> int:
    return position["instrument_id"]


def test_instrument_patch_is_partial() -> None:
    share = _share(name="ACME", ticker="ACME", ccy="USD")
    iid = _instrument_of(share)
    response = client.patch(
        f"/api/instruments/{iid}", json={"name": "ACME Corp", "isin": "US0000000001"}
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["name"], body["isin"], body["ticker"], body["ccy"]) == (
        "ACME Corp",
        "US0000000001",
        "ACME",
        "USD",
    )
    assert body["price_source"] == "manual"
    # Explicit null clears a nullable field; the others stay.
    cleared = client.patch(f"/api/instruments/{iid}", json={"isin": None}).json()
    assert cleared["isin"] is None and cleared["name"] == "ACME Corp"
    assert client.get(f"/api/instruments/{iid}").json() == cleared


def test_instrument_patch_validation_and_not_found() -> None:
    iid = _instrument_of(_share())
    assert client.patch("/api/instruments/999", json={"name": "x"}).status_code == 404
    for field in ("name", "ticker", "ccy", "price_source"):
        assert client.patch(f"/api/instruments/{iid}", json={field: None}).status_code == 422
    unknown = client.patch(f"/api/instruments/{iid}", json={"ccy": "XXX"})
    assert (unknown.status_code, unknown.json()["detail"]) == (422, "Unknown currency XXX")
    assert client.get(f"/api/instruments/{iid}").json()["ccy"] == "USD"
    assert client.patch(f"/api/instruments/{iid}", json={"price_source": "nope"}).status_code == 422


def test_instrument_patch_duplicates_are_409() -> None:
    first = _instrument_of(_share(name="A @ x", ticker="AAA", ccy="USD"))
    second = _instrument_of(_share(name="B @ x", ticker="BBB", ccy="USD"))
    assert client.patch(f"/api/instruments/{second}", json={"ticker": "AAA"}).status_code == 409
    # Same ticker in another currency is fine; then moving it into a taken (ticker, ccy) is not.
    assert (
        client.patch(f"/api/instruments/{second}", json={"ticker": "AAA", "ccy": "EUR"}).status_code
        == 200
    )
    assert client.patch(f"/api/instruments/{second}", json={"ccy": "USD"}).status_code == 409
    # (price_source, external_id)
    ok = client.patch(
        f"/api/instruments/{first}", json={"price_source": "coingecko", "external_id": "k"}
    )
    assert ok.status_code == 200
    clash = client.patch(
        f"/api/instruments/{second}", json={"price_source": "coingecko", "external_id": "k"}
    )
    assert clash.status_code == 409
    assert client.get(f"/api/instruments/{second}").json()["price_source"] == "manual"


def _usd_share_with_draft() -> tuple[dict, dict]:
    """A USD share, a draft on D1 with qty 3 at price 10, and EUR / USD rates."""
    share = _share(name="ACME @ Broker", ticker="ACME", ccy="USD")
    _put_rates(D1, USD="90", EUR="100")
    draft = _create(D1)
    _upsert(draft["id"], [{"position_id": share["id"], "qty": "3", "price": "10"}])
    return share, draft


def test_instrument_ccy_change_cascades_to_positions_and_the_draft() -> None:
    share, draft = _usd_share_with_draft()
    other = _position(
        name="ACME @ Other", asset_class="share", ccy="USD", instrument_id=share["instrument_id"]
    )
    archived = _position(
        name="ACME old", asset_class="share", ccy="USD", instrument_id=share["instrument_id"]
    )
    client.patch(f"/api/positions/{archived['id']}", json={"is_active": False})

    response = client.patch(f"/api/instruments/{share['instrument_id']}", json={"ccy": "EUR"})
    assert response.status_code == 200, response.text
    assert response.json()["ccy"] == "EUR"
    for position in (share, other, archived):
        assert client.get(f"/api/positions/{position['id']}").json()["ccy"] == "EUR"

    row = _by_position(client.get(f"/api/snapshots/{draft['id']}").json())[share["id"]]
    assert (row["ccy"], row["qty"], row["price"]) == ("EUR", "3.00000000", "10.00000000")
    assert row["value_ccy"] == "30.0000"  # kept, not converted
    assert row["fx_rate"] == "100.00000000"
    assert row["value_base"] == "3000.0000"


def test_instrument_ccy_change_leaves_final_and_reopened_snapshots_alone(
    session: Session,
) -> None:
    share, draft = _usd_share_with_draft()
    _finalize(draft["id"])
    second = _create(D2)  # rates copied from D1
    _finalize(second["id"])
    reopened = client.post(f"/api/snapshots/{second['id']}/reopen", json={"reason": "x"})
    assert reopened.status_code == 200
    # A reopened snapshot is the only draft; an instrument edit must not touch its rows.
    before = {
        i.id: (i.ccy, i.fx_rate, i.value_base) for i in session.scalars(select(SnapshotItem)).all()
    }
    assert (
        client.patch(f"/api/instruments/{share['instrument_id']}", json={"ccy": "EUR"}).status_code
        == 200
    )
    session.expire_all()
    after = {
        i.id: (i.ccy, i.fx_rate, i.value_base) for i in session.scalars(select(SnapshotItem)).all()
    }
    assert after == before


def test_instrument_ccy_change_without_a_new_rate_is_422_and_rolls_back() -> None:
    share = _share(name="ACME @ Broker", ticker="ACME", ccy="USD")
    _put_rates(D1, USD="90")  # no GBP rate on the draft date
    draft = _create(D1)
    _upsert(draft["id"], [{"position_id": share["id"], "qty": "3", "price": "10"}])
    response = client.patch(f"/api/instruments/{share['instrument_id']}", json={"ccy": "GBP"})
    assert response.status_code == 422
    assert "GBP" in response.json()["detail"]
    assert client.get(f"/api/instruments/{share['instrument_id']}").json()["ccy"] == "USD"
    assert client.get(f"/api/positions/{share['id']}").json()["ccy"] == "USD"
    row = _by_position(client.get(f"/api/snapshots/{draft['id']}").json())[share["id"]]
    assert row["ccy"] == "USD" and row["fx_rate"] == "90.00000000"


def test_instrument_ccy_change_that_collides_on_a_position_is_409() -> None:
    share = _share(name="ACME @ Broker", ticker="ACME", ccy="USD")
    # Same name and institution already exists in EUR.
    _position(name="ACME @ Broker", asset_class="bank_cash", ccy="EUR")
    assert (
        client.patch(f"/api/instruments/{share['instrument_id']}", json={"ccy": "EUR"}).status_code
        == 409
    )
    assert client.get(f"/api/positions/{share['id']}").json()["ccy"] == "USD"


def test_instrument_ccy_change_without_any_draft_just_updates() -> None:
    share = _share()
    assert (
        client.patch(f"/api/instruments/{share['instrument_id']}", json={"ccy": "EUR"}).status_code
        == 200
    )
    assert client.get(f"/api/positions/{share['id']}").json()["ccy"] == "EUR"


# --- PATCH position ccy -------------------------------------------------------------------


def test_position_ccy_change_revalues_the_draft_row_only() -> None:
    bank = _position(name="Bank", ccy="USD")
    _put_rates(D1, USD="90", EUR="100")
    first = _create(D1)
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "50"}])
    _finalize(first["id"])
    draft = _create(D2)  # copies the balance, rates copied from D1
    assert _by_position(draft)[bank["id"]]["value_base"] == "4500.0000"
    _put_rates(D2, EUR="110")

    response = client.patch(f"/api/positions/{bank['id']}", json={"ccy": "EUR"})
    assert response.status_code == 200, response.text
    assert response.json()["ccy"] == "EUR"
    row = _by_position(client.get(f"/api/snapshots/{draft['id']}").json())[bank["id"]]
    assert (row["ccy"], row["value_ccy"], row["fx_rate"], row["value_base"]) == (
        "EUR",
        "50.0000",
        "110.00000000",
        "5500.0000",
    )
    old = _by_position(client.get(f"/api/snapshots/{first['id']}").json())[bank["id"]]
    assert (old["ccy"], old["fx_rate"], old["value_base"]) == ("USD", "90.00000000", "4500.0000")


def test_position_ccy_change_for_securities_is_422() -> None:
    share = _share(ccy="USD")
    response = client.patch(f"/api/positions/{share['id']}", json={"ccy": "EUR"})
    assert response.status_code == 422
    assert "instrument" in response.json()["detail"]
    assert client.get(f"/api/positions/{share['id']}").json()["ccy"] == "USD"
    # Re-sending the current currency is not a change.
    assert client.patch(f"/api/positions/{share['id']}", json={"ccy": "USD"}).status_code == 200


def test_position_ccy_change_without_a_rate_is_422_and_rolls_back() -> None:
    bank = _position(name="Bank", ccy="USD")
    _put_rates(D1, USD="90")
    draft = _create(D1)
    response = client.patch(f"/api/positions/{bank['id']}", json={"ccy": "GBP"})
    assert response.status_code == 422
    assert client.get(f"/api/positions/{bank['id']}").json()["ccy"] == "USD"
    row = _by_position(client.get(f"/api/snapshots/{draft['id']}").json())[bank["id"]]
    assert row["ccy"] == "USD"


def test_position_ccy_change_unknown_currency_and_duplicate() -> None:
    bank = _position(name="Bank", ccy="USD")
    _position(name="Bank", ccy="EUR")
    unknown = client.patch(f"/api/positions/{bank['id']}", json={"ccy": "XXX"})
    assert (unknown.status_code, unknown.json()["detail"]) == (422, "Unknown currency XXX")
    assert client.patch(f"/api/positions/{bank['id']}", json={"ccy": "EUR"}).status_code == 409


def test_position_ccy_change_does_not_touch_a_reopened_snapshot() -> None:
    bank = _position(name="Bank", ccy="USD")
    _put_rates(D1, USD="90", EUR="100")
    first = _create(D1)
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "50"}])
    _finalize(first["id"])
    client.post(f"/api/snapshots/{first['id']}/reopen", json={"reason": "x"})
    assert client.patch(f"/api/positions/{bank['id']}", json={"ccy": "EUR"}).status_code == 200
    row = _by_position(client.get(f"/api/snapshots/{first['id']}").json())[bank["id"]]
    assert (row["ccy"], row["fx_rate"], row["value_base"]) == ("USD", "90.00000000", "4500.0000")


# --- history by asset class ---------------------------------------------------------------


def _legacy_snapshot(session: Session, date: dt.date, by_class: dict[AssetClass, str]) -> None:
    snapshot = Snapshot(
        date=date,
        status=SnapshotStatus.FINAL,
        source=SnapshotSource.LEGACY_IMPORT,
        finalized_at=dt.datetime.now(dt.UTC),
    )
    session.add(snapshot)
    session.flush()
    for asset_class, value in by_class.items():
        session.add(
            SnapshotItem(
                snapshot_id=snapshot.id,
                position_id=None,
                asset_class=asset_class,
                ccy="RUB",
                fx_rate=D(1),
                value_ccy=D(value),
                value_base=D(value),
            )
        )
    session.commit()


def test_history_is_empty_without_final_snapshots() -> None:
    assert client.get("/api/history/by-asset-class").json() == []
    _create(D1)
    assert client.get("/api/history/by-asset-class").json() == []


def test_history_lists_final_snapshots_oldest_first_with_class_totals(session: Session) -> None:
    _legacy_snapshot(
        session, dt.date(2025, 12, 27), {AssetClass.RECEIVABLE: "70", AssetClass.BANK_CASH: "30"}
    )
    bank = _position(name="Bank")
    owed = _position(name="Owed", asset_class="liability")
    first = _create(D1)
    _upsert(
        first["id"],
        [
            {"position_id": bank["id"], "value_ccy": "100"},
            {"position_id": owed["id"], "value_ccy": "-40"},
        ],
    )
    _finalize(first["id"])
    second = _create(D2)  # stays a draft

    response = client.get("/api/history/by-asset-class")
    assert response.status_code == 200
    points = response.json()
    assert [p["date"] for p in points] == ["2025-12-27", D1]
    assert points[0]["by_asset_class"] == [
        {"asset_class": "bank_cash", "value_base": "30.0000"},
        {"asset_class": "receivable", "value_base": "70.0000"},
    ]
    assert points[1]["snapshot_id"] == first["id"]
    assert points[1]["by_asset_class"] == [
        {"asset_class": "bank_cash", "value_base": "100.0000"},
        {"asset_class": "liability", "value_base": "-40.0000"},
    ]
    assert second["id"] not in {p["snapshot_id"] for p in points}


def test_history_uses_a_constant_number_of_queries(session: Session) -> None:
    for day in range(1, 31):
        _legacy_snapshot(
            session,
            dt.date(2026, 1, 1) + dt.timedelta(days=day),
            {AssetClass.BANK_CASH: str(day), AssetClass.DEPOSIT: "5"},
        )
    statements: list[str] = []

    def count(conn, cursor, statement, *args) -> None:
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", count)
    try:
        points = history.by_asset_class(session)
    finally:
        event.remove(engine, "before_cursor_execute", count)
    assert len(points) == 30
    assert len(statements) == 1


def test_fx_rate_sources_are_stored_as_cbr(session: Session, fx_provider: FakeFxProvider) -> None:
    fx_provider.error = None
    fx_provider.rates = dict(CBR_RATES)
    client.post(f"/api/fx-rates/{D1}/refresh")
    sources = {r.source for r in session.scalars(select(FxRate)).all()}
    assert sources == {FxSource.CBR}
