"""API tests on synthetic data against the test database."""

import datetime as dt
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.main import app
from app.models import Position, Snapshot, SnapshotItem
from app.schemas.enums import AssetClass, SnapshotSource, SnapshotStatus

client = TestClient(app)


def _instrument(**overrides: object) -> dict:
    payload = {
        "asset_class": "share",
        "ticker": "ACME",
        "name": "Acme Corp",
        "ccy": "USD",
    }
    return payload | overrides


def _create_instrument(**overrides: object) -> dict:
    response = client.post("/api/instruments", json=_instrument(**overrides))
    assert response.status_code == 201, response.text
    return response.json()


def _create_position(**overrides: object) -> dict:
    payload = {"name": "Main account", "asset_class": "bank_cash", "ccy": "RUB"} | overrides
    response = client.post("/api/positions", json=payload)
    assert response.status_code == 201, response.text
    return response.json()


# --- currencies ---------------------------------------------------------------------------


def test_currencies_seeded_with_rub_as_base() -> None:
    data = client.get("/api/currencies").json()
    assert {c["code"] for c in data} == {"RUB", "USD", "EUR", "CNY", "GBP", "CHF", "CAD", "RSD"}
    assert [c["code"] for c in data if c["is_base"]] == ["RUB"]


# --- instruments --------------------------------------------------------------------------


def test_create_and_get_instrument() -> None:
    created = _create_instrument(face_value="1000", isin="US0000000001")
    assert created["price_source"] == "manual"
    assert created["face_value"] == "1000.0000"
    fetched = client.get(f"/api/instruments/{created['id']}").json()
    assert fetched == created


def test_list_instruments_filters_by_asset_class() -> None:
    _create_instrument(ticker="AAA")
    _create_instrument(
        ticker="BTC", asset_class="crypto", price_source="coingecko", external_id="bitcoin"
    )
    assert len(client.get("/api/instruments").json()) == 2
    crypto = client.get("/api/instruments", params={"asset_class": "crypto"}).json()
    assert [i["ticker"] for i in crypto] == ["BTC"]


def test_instrument_not_found() -> None:
    assert client.get("/api/instruments/999").status_code == 404


def test_instrument_rejects_non_security_class() -> None:
    response = client.post("/api/instruments", json=_instrument(asset_class="deposit"))
    assert response.status_code == 422


def test_instrument_unknown_currency() -> None:
    response = client.post("/api/instruments", json=_instrument(ccy="XXX"))
    assert response.status_code == 422


def test_instrument_duplicate_ticker_ccy_conflicts() -> None:
    _create_instrument()
    assert client.post("/api/instruments", json=_instrument()).status_code == 409


# --- positions ----------------------------------------------------------------------------


def test_create_position_defaults() -> None:
    position = _create_position()
    assert position["is_active"] is True
    assert position["in_invest_portfolio"] is False
    assert position["instrument_id"] is None


def test_security_position_requires_matching_instrument() -> None:
    instrument = _create_instrument()
    ok = _create_position(
        name="ACME @ broker", asset_class="share", ccy="USD", instrument_id=instrument["id"]
    )
    assert ok["instrument_id"] == instrument["id"]

    base = {"name": "x", "asset_class": "share", "ccy": "USD"}
    assert client.post("/api/positions", json=base).status_code == 422
    wrong_ccy = base | {"ccy": "EUR", "instrument_id": instrument["id"]}
    assert client.post("/api/positions", json=wrong_ccy).status_code == 422
    wrong_class = base | {"asset_class": "bond", "instrument_id": instrument["id"]}
    assert client.post("/api/positions", json=wrong_class).status_code == 422
    missing = base | {"instrument_id": 12345}
    assert client.post("/api/positions", json=missing).status_code == 422


def test_non_security_position_rejects_instrument() -> None:
    instrument = _create_instrument()
    response = client.post(
        "/api/positions",
        json={"name": "x", "asset_class": "cash", "ccy": "USD", "instrument_id": instrument["id"]},
    )
    assert response.status_code == 422


def test_position_duplicate_conflicts() -> None:
    _create_position(institution="Bank")
    response = client.post(
        "/api/positions",
        json={
            "name": "Main account",
            "asset_class": "bank_cash",
            "ccy": "RUB",
            "institution": "Bank",
        },
    )
    assert response.status_code == 409


def test_archive_hides_position_unless_requested() -> None:
    position = _create_position()
    patched = client.patch(f"/api/positions/{position['id']}", json={"is_active": False})
    assert patched.status_code == 200
    assert patched.json()["is_active"] is False
    assert client.get("/api/positions").json() == []
    archived = client.get("/api/positions", params={"include_archived": True}).json()
    assert [p["id"] for p in archived] == [position["id"]]
    assert client.get(f"/api/positions/{position['id']}").json()["is_active"] is False


def test_patch_changes_only_sent_fields() -> None:
    position = _create_position(institution="Bank", comment="keep me")
    updated = client.patch(f"/api/positions/{position['id']}", json={"name": "Renamed"}).json()
    assert updated["name"] == "Renamed"
    assert updated["institution"] == "Bank"
    assert updated["comment"] == "keep me"


def test_patch_cannot_null_required_fields() -> None:
    position = _create_position()
    assert client.patch(f"/api/positions/{position['id']}", json={"name": None}).status_code == 422


def test_patch_cannot_detach_instrument_from_security() -> None:
    instrument = _create_instrument()
    position = _create_position(
        name="p", asset_class="share", ccy="USD", instrument_id=instrument["id"]
    )
    response = client.patch(f"/api/positions/{position['id']}", json={"instrument_id": None})
    assert response.status_code == 422
    assert (
        client.get(f"/api/positions/{position['id']}").json()["instrument_id"] == instrument["id"]
    )


def test_list_positions_filters_by_asset_class() -> None:
    _create_position(name="a")
    _create_position(name="b", asset_class="cash")
    result = client.get("/api/positions", params={"asset_class": "cash"}).json()
    assert [p["name"] for p in result] == ["b"]


def test_position_not_found() -> None:
    assert client.get("/api/positions/999").status_code == 404
    assert client.patch("/api/positions/999", json={"name": "x"}).status_code == 404


def test_position_without_institution_is_unique_too() -> None:
    payload = {"name": "Cash", "asset_class": "cash", "ccy": "RUB"}
    assert client.post("/api/positions", json=payload).status_code == 201
    assert client.post("/api/positions", json=payload).status_code == 409


@pytest.mark.parametrize(
    ("asset_class", "ccy", "expected"),
    [
        ("bond", "USD", True),
        ("deposit", "RUB", True),
        ("share", "RUB", True),
        ("deposit", "USD", False),
        ("share", "USD", False),
        ("fund", "RUB", False),
        ("bank_cash", "RUB", False),
    ],
)
def test_invest_portfolio_default_when_not_sent(asset_class: str, ccy: str, expected: bool) -> None:
    extra: dict = {}
    if asset_class in ("bond", "share", "fund"):
        extra["instrument_id"] = _create_instrument(
            asset_class=asset_class, ticker=f"T-{asset_class}-{ccy}", ccy=ccy
        )["id"]
    position = _create_position(name="p", asset_class=asset_class, ccy=ccy, **extra)
    assert position["in_invest_portfolio"] is expected


def test_explicit_invest_flag_wins_over_default() -> None:
    assert (
        _create_position(asset_class="deposit", in_invest_portfolio=False)["in_invest_portfolio"]
        is False
    )
    assert (
        _create_position(name="d2", asset_class="deposit", in_invest_portfolio=True)[
            "in_invest_portfolio"
        ]
        is True
    )


# --- snapshots ----------------------------------------------------------------------------


def _item(
    snapshot: Snapshot,
    position: Position | None,
    asset_class: AssetClass,
    ccy: str,
    value: str,
    fx: str,
) -> SnapshotItem:
    value_ccy = Decimal(value)
    return SnapshotItem(
        snapshot=snapshot,
        position=position,
        asset_class=asset_class,
        ccy=ccy,
        fx_rate=Decimal(fx),
        value_ccy=value_ccy,
        value_base=(value_ccy * Decimal(fx)).quantize(Decimal("0.01")),
    )


@pytest.fixture
def two_snapshots(session: Session) -> tuple[Snapshot, Snapshot]:
    account = Position(name="Account", asset_class=AssetClass.BANK_CASH, ccy="USD")
    card = Position(name="Card", asset_class=AssetClass.LIABILITY, ccy="RUB")
    older = Snapshot(
        date=dt.date(2026, 1, 3), status=SnapshotStatus.FINAL, source=SnapshotSource.LEGACY_IMPORT
    )
    newer = Snapshot(
        date=dt.date(2026, 1, 10), status=SnapshotStatus.FINAL, source=SnapshotSource.APP, note="n"
    )
    session.add_all(
        [
            _item(older, None, AssetClass.BANK_CASH, "RUB", "1000", "1"),
            _item(newer, account, AssetClass.BANK_CASH, "USD", "10", "80"),
            _item(newer, card, AssetClass.LIABILITY, "RUB", "-300", "1"),
        ]
    )
    session.commit()
    return older, newer


def test_snapshot_list_newest_first_with_totals(two_snapshots: tuple[Snapshot, Snapshot]) -> None:
    data = client.get("/api/snapshots").json()
    assert [s["date"] for s in data] == ["2026-01-10", "2026-01-03"]
    assert data[0]["totals"] == {
        "assets_base": "800.0000",
        "liabilities_base": "-300.0000",
        "net_worth_base": "500.0000",
    }
    assert data[0]["note"] == "n"
    assert data[1]["totals"]["net_worth_base"] == "1000.0000"


def test_snapshot_detail_has_items_and_breakdowns(
    two_snapshots: tuple[Snapshot, Snapshot],
) -> None:
    _, newer = two_snapshots
    detail = client.get(f"/api/snapshots/{newer.id}").json()
    assert detail["totals"]["net_worth_base"] == "500.0000"
    assert {i["position_name"] for i in detail["items"]} == {"Account", "Card"}
    assert detail["by_asset_class"] == [
        {"asset_class": "bank_cash", "value_base": "800.0000"},
        {"asset_class": "liability", "value_base": "-300.0000"},
    ]
    assert detail["by_currency"] == [
        {"ccy": "RUB", "value_ccy": "-300.0000", "value_base": "-300.0000"},
        {"ccy": "USD", "value_ccy": "10.0000", "value_base": "800.0000"},
    ]


def test_legacy_snapshot_items_have_no_position(two_snapshots: tuple[Snapshot, Snapshot]) -> None:
    older, _ = two_snapshots
    item = client.get(f"/api/snapshots/{older.id}").json()["items"][0]
    assert item["position_id"] is None and item["position_name"] is None
    assert item["qty"] is None and item["price"] is None


def test_snapshot_not_found() -> None:
    assert client.get("/api/snapshots/999").status_code == 404


def test_snapshot_list_empty() -> None:
    assert client.get("/api/snapshots").json() == []


def test_create_position_null_invest_flag_applies_default() -> None:
    response = client.post(
        "/api/positions",
        json={
            "name": "Raif deposit",
            "asset_class": "deposit",
            "ccy": "RUB",
            "in_invest_portfolio": None,
        },
    )
    assert response.status_code == 201
    assert response.json()["in_invest_portfolio"] is True
