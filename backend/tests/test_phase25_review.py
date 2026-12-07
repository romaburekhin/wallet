"""Phase 2.5 review follow-ups: reopened snapshots after a currency change, CBR error paths,
security reclassification with a currency, and the migration round trip."""

from pathlib import Path

import pytest
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import inspect

from alembic import command
from app.db import engine
from app.providers.cbr import CbrUnavailable
from app.schemas.enums import SnapshotStatus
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
from tests.test_phase25_api import CBR_RATES, NON_BASE, _stored

from app.main import app  # isort: skip

client = TestClient(app)

BACKEND_DIR = Path(__file__).resolve().parents[1]


def _reopened_row_after_currency_change(change_ccy) -> dict:
    """Final D1 with a USD row, then the currency changes, then D1 is reopened and the row
    is edited: it must stay in USD at D1's USD rate."""
    bank = _position(name="Bank", ccy="USD")
    _put_rates(D1, USD="90", EUR="100")
    first = _create(D1)
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "50"}])
    _finalize(first["id"])
    change_ccy(bank)
    client.post(f"/api/snapshots/{first['id']}/reopen", json={"reason": "typo"})
    detail = _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "60"}])
    return _by_position(detail)[bank["id"]]


def test_reopened_row_keeps_its_currency_after_a_position_ccy_change() -> None:
    def change(bank: dict) -> None:
        assert client.patch(f"/api/positions/{bank['id']}", json={"ccy": "EUR"}).status_code == 200

    row = _reopened_row_after_currency_change(change)
    assert (row["ccy"], row["fx_rate"], row["value_ccy"], row["value_base"]) == (
        "USD",
        "90.00000000",
        "60.0000",
        "5400.0000",
    )


def test_reopened_row_keeps_its_currency_after_an_instrument_ccy_change() -> None:
    share = _share(name="ACME @ Broker", ticker="ACME", ccy="USD")
    _put_rates(D1, USD="90", EUR="100")
    first = _create(D1)
    _upsert(first["id"], [{"position_id": share["id"], "qty": "3", "price": "10"}])
    _finalize(first["id"])
    patched = client.patch(f"/api/instruments/{share['instrument_id']}", json={"ccy": "EUR"})
    assert patched.status_code == 200
    client.post(f"/api/snapshots/{first['id']}/reopen", json={"reason": "typo"})
    detail = _upsert(first["id"], [{"position_id": share["id"], "qty": "4", "price": "10"}])
    row = _by_position(detail)[share["id"]]
    assert (row["ccy"], row["fx_rate"], row["value_base"]) == (
        "USD",
        "90.00000000",
        "3600.0000",
    )


def test_a_row_added_to_a_reopened_snapshot_uses_the_positions_current_currency() -> None:
    bank = _position(name="Bank", ccy="USD")
    _put_rates(D1, USD="90", EUR="100")
    first = _create(D1)
    _finalize(first["id"])
    new = _position(name="New", ccy="EUR")
    client.post(f"/api/snapshots/{first['id']}/reopen", json={"reason": "forgot"})
    detail = _upsert(first["id"], [{"position_id": new["id"], "value_ccy": "1"}])
    assert _by_position(detail)[new["id"]]["fx_rate"] == "100.00000000"
    assert bank


def test_refresh_on_a_reopened_draft_recomputes_it(fx_provider: FakeFxProvider) -> None:
    bank = _position(name="Bank", ccy="USD")
    _put_rates(D1, USD="90")
    first = _create(D1)
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "10"}])
    _finalize(first["id"])
    client.post(f"/api/snapshots/{first['id']}/reopen", json={"reason": "rates"})
    fx_provider.error = None
    fx_provider.rates = dict(CBR_RATES)
    response = client.post(f"/api/fx-rates/{D1}/refresh")
    assert response.status_code == 200, response.text
    detail = client.get(f"/api/snapshots/{first['id']}").json()
    assert detail["status"] == SnapshotStatus.DRAFT
    assert _by_position(detail)[bank["id"]]["value_base"] == "805.0000"
    assert set(_stored(D1)) == set(NON_BASE)


def test_refresh_for_a_date_the_cbr_has_not_published_is_502_with_a_clear_message(
    fx_provider: FakeFxProvider,
) -> None:
    fx_provider.error = CbrUnavailable("The CBR hasn't published rates for 2026-01-03 yet")
    response = client.post(f"/api/fx-rates/{D1}/refresh")
    assert response.status_code == 502
    assert response.json()["detail"] == "The CBR hasn't published rates for 2026-01-03 yet"


def test_create_for_an_unpublished_date_copies_the_latest_rates(
    fx_provider: FakeFxProvider,
) -> None:
    _put_rates(D1, USD="90")
    _finalize(_create(D1)["id"])
    fx_provider.error = CbrUnavailable("The CBR hasn't published rates for 2026-01-10 yet")
    assert client.post("/api/snapshots", json={"date": D2}).status_code == 201
    assert _stored(D2)["USD"]["source"] == "manual"


def test_refresh_with_a_currency_missing_reports_it_from_one_request(
    fx_provider: FakeFxProvider,
) -> None:
    fx_provider.error = None
    fx_provider.rates = {k: v for k, v in CBR_RATES.items() if k not in ("CHF", "CAD")}
    response = client.post(f"/api/fx-rates/{D1}/refresh")
    assert response.status_code == 502
    assert response.json()["detail"] == "CBR has no rate for CAD, CHF"
    assert len(fx_provider.calls) == 1


def test_reclassifying_to_a_security_may_set_the_instruments_currency() -> None:
    instrument = client.post(
        "/api/instruments",
        json={"asset_class": "share", "ticker": "ACME", "name": "ACME", "ccy": "USD"},
    ).json()
    cash = _position(name="Was cash", ccy="RUB")
    _put_rates(D1, USD="90")
    draft = _create(D1)
    response = client.patch(
        f"/api/positions/{cash['id']}",
        json={"asset_class": "share", "instrument_id": instrument["id"], "ccy": "USD"},
    )
    assert response.status_code == 200, response.text
    assert (response.json()["asset_class"], response.json()["ccy"]) == ("share", "USD")
    row = _by_position(client.get(f"/api/snapshots/{draft['id']}").json())[cash["id"]]
    assert row["ccy"] == "USD" and row["fx_rate"] == "90.00000000"
    # A currency that is not the instrument's is still refused.
    other = _position(name="Other", ccy="RUB")
    refused = client.patch(
        f"/api/positions/{other['id']}",
        json={"asset_class": "share", "instrument_id": instrument["id"], "ccy": "EUR"},
    )
    assert refused.status_code == 422


def test_migration_downgrade_upgrade_round_trip() -> None:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    command.downgrade(config, "c3f1a7d2e9b4")  # just before drop_cash_flows (d5b8e3c1a7f2)
    assert "cash_flows" in inspect(engine).get_table_names()
    command.upgrade(config, "head")
    assert "cash_flows" not in inspect(engine).get_table_names()
    with engine.connect() as conn:
        enums = {
            row[0]
            for row in conn.exec_driver_sql("SELECT typname FROM pg_type WHERE typtype = 'e'")
        }
    assert not {"cash_flow_type", "income_subtype"} & enums


@pytest.mark.parametrize("ccy", ["XXX"])
def test_unknown_ccy_message_is_explicit_on_both_endpoints(ccy: str) -> None:
    share = _share()
    bank = _position(name="Bank")
    for url in (f"/api/instruments/{share['instrument_id']}", f"/api/positions/{bank['id']}"):
        response = client.patch(url, json={"ccy": ccy})
        assert response.json()["detail"] == f"Unknown currency {ccy}"
