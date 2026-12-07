"""Check-in rules: pure row validation, and the phase 5 price-origin rules (database-backed)."""

import datetime as dt
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.main import app
from app.schemas.enums import AssetClass, PriceSource
from app.services.checkin import validate_row_fields
from app.services.errors import ValidationFailed
from tests.conftest import FakePriceProvider
from tests.test_checkin_api import _by_position, _create, _finalize, _position, _upsert
from tests.test_prices_service import _detail, _draft, _row, _security

D = Decimal
client = TestClient(app)
Providers = dict[PriceSource, FakePriceProvider]


@pytest.mark.parametrize("asset_class", [AssetClass.SHARE, AssetClass.BOND, AssetClass.CRYPTO])
def test_security_rows_need_qty_and_price_only(asset_class: AssetClass) -> None:
    validate_row_fields(asset_class, D(1), D(2), None)
    validate_row_fields(asset_class, D(0), D(0), None)
    for qty, price, value in [(None, D(1), None), (D(1), None, None), (D(1), D(1), D(1))]:
        with pytest.raises(ValidationFailed):
            validate_row_fields(asset_class, qty, price, value)


@pytest.mark.parametrize("asset_class", [AssetClass.BANK_CASH, AssetClass.DEPOSIT])
def test_balance_rows_need_value_only(asset_class: AssetClass) -> None:
    validate_row_fields(asset_class, None, None, D(-5))
    for qty, price, value in [(None, None, None), (D(1), None, D(1)), (None, D(1), D(1))]:
        with pytest.raises(ValidationFailed):
            validate_row_fields(asset_class, qty, price, value)


def test_liability_value_must_not_be_positive() -> None:
    validate_row_fields(AssetClass.LIABILITY, None, None, D(0))
    validate_row_fields(AssetClass.LIABILITY, None, None, D(-1))
    with pytest.raises(ValidationFailed, match="liability"):
        validate_row_fields(AssetClass.LIABILITY, None, None, D("0.0001"))


# --- phase 5: price origin rules (database-backed) ------------------------------------------


def _moex_priced_draft(price_providers: Providers) -> tuple[dict, int]:
    """A draft whose share row got its price from a (fake) MOEX refresh; returns (position, id)."""
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share])  # dated 2026-01-03, a Saturday
    price_providers[PriceSource.MOEX].quote("GAZP", "100", "RUB", dt.date(2026, 1, 2))
    response = client.post(f"/api/snapshots/{snapshot_id}/prices/refresh")
    assert response.status_code == 200, response.text
    assert _row(_detail(snapshot_id), share)["price_origin"] == "moex"
    return share, snapshot_id


def test_draft_rows_start_carried() -> None:
    share = _security("Gazprom", "GAZP")
    bank = _position(name="Main account")

    detail = _create("2026-01-03")

    rows = _by_position(detail)
    assert (rows[share["id"]]["price_origin"], rows[share["id"]]["price_date"]) == ("carried", None)
    assert (rows[bank["id"]]["price_origin"], rows[bank["id"]]["price_date"]) == (None, None)


def test_next_draft_carries_last_weeks_price_and_quote_date(price_providers: Providers) -> None:
    share, snapshot_id = _moex_priced_draft(price_providers)
    _finalize(snapshot_id)

    detail = _create("2026-01-10")

    row = _row(detail, share)
    assert row["price"] == "100.00000000"
    assert (row["price_origin"], row["price_date"]) == ("carried", "2026-01-02")


def test_price_change_marks_manual(price_providers: Providers) -> None:
    share, snapshot_id = _moex_priced_draft(price_providers)

    detail = _upsert(snapshot_id, [{"position_id": share["id"], "qty": "10", "price": "101"}])

    row = _row(detail, share)
    assert (row["price_origin"], row["price_date"]) == ("manual", None)


def test_qty_change_keeps_origin(price_providers: Providers) -> None:
    share, snapshot_id = _moex_priced_draft(price_providers)

    detail = _upsert(snapshot_id, [{"position_id": share["id"], "qty": "12", "price": "100"}])

    row = _row(detail, share)
    assert (row["price_origin"], row["price_date"]) == ("moex", "2026-01-02")
    assert row["value_ccy"] == "1200.0000"


def test_same_price_keeps_origin(price_providers: Providers) -> None:
    share, snapshot_id = _moex_priced_draft(price_providers)

    detail = _upsert(snapshot_id, [{"position_id": share["id"], "qty": "10", "price": "100.0"}])

    assert _row(detail, share)["price_origin"] == "moex"


def _remove_row(snapshot_id: int, position: dict) -> None:
    response = client.delete(f"/api/snapshots/{snapshot_id}/items/{position['id']}")
    assert response.status_code == 200


def test_new_row_is_carried_only_for_a_zero_or_last_weeks_price() -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _create("2026-01-03")["id"]  # no previous final week
    _remove_row(snapshot_id, share)

    detail = _upsert(snapshot_id, [{"position_id": share["id"], "qty": "1", "price": "0"}])
    assert _row(detail, share)["price_origin"] == "carried"  # placeholder

    _remove_row(snapshot_id, share)
    detail = _upsert(snapshot_id, [{"position_id": share["id"], "qty": "1", "price": "7"}])
    assert _row(detail, share)["price_origin"] == "manual"  # nothing to carry: typed


def test_restore_with_last_weeks_price_is_carried(price_providers: Providers) -> None:
    share, first_id = _moex_priced_draft(price_providers)
    _finalize(first_id)
    second_id = _create("2026-01-10")["id"]
    _remove_row(second_id, share)

    detail = _upsert(second_id, [{"position_id": share["id"], "qty": "10", "price": "100"}])

    row = _row(detail, share)
    assert (row["price_origin"], row["price_date"]) == ("carried", "2026-01-02")
    detail = _upsert(second_id, [{"position_id": share["id"], "qty": "10", "price": "101"}])
    assert _row(detail, share)["price_origin"] == "manual"


def test_undo_remove_of_a_typed_price_stays_manual_and_a_refresh_skips_it(
    price_providers: Providers,
) -> None:
    share, first_id = _moex_priced_draft(price_providers)
    _finalize(first_id)
    second_id = _create("2026-01-10")["id"]
    _upsert(second_id, [{"position_id": share["id"], "qty": "10", "price": "55"}])
    _remove_row(second_id, share)

    detail = _upsert(second_id, [{"position_id": share["id"], "qty": "10", "price": "55"}])  # undo

    assert _row(detail, share)["price_origin"] == "manual"
    price_providers[PriceSource.MOEX].quote("GAZP", "99", "RUB", dt.date(2026, 1, 9))
    rows = client.post(f"/api/snapshots/{second_id}/prices/refresh").json()["rows"]
    assert [r["status"] for r in rows] == ["skipped_manual"]
    assert _row(_detail(second_id), share)["price"] == "55.00000000"


def test_restoring_a_pre_phase_5_revision_gives_manual(session: Session) -> None:
    share = _security("Gazprom", "GAZP")
    snapshot_id = _draft([share])
    _upsert(snapshot_id, [{"position_id": share["id"], "qty": "10", "price": "5"}])
    _finalize(snapshot_id)
    client.post(f"/api/snapshots/{snapshot_id}/reopen", json={"reason": "check"})
    session.execute(
        text(
            "UPDATE snapshot_revisions SET items_before = (SELECT jsonb_agg("
            "elem - 'price_origin' - 'price_date') FROM jsonb_array_elements(items_before) elem)"
        )
    )
    session.commit()

    assert client.delete(f"/api/snapshots/{snapshot_id}").status_code == 204

    assert _row(_detail(snapshot_id), share)["price_origin"] == "manual"


def test_cancelled_reopen_restores_origin_and_date(price_providers: Providers) -> None:
    share, snapshot_id = _moex_priced_draft(price_providers)
    _finalize(snapshot_id)
    client.post(f"/api/snapshots/{snapshot_id}/reopen", json={"reason": "check"})
    _upsert(snapshot_id, [{"position_id": share["id"], "qty": "10", "price": "5"}])
    assert _row(_detail(snapshot_id), share)["price_origin"] == "manual"

    assert client.delete(f"/api/snapshots/{snapshot_id}").status_code == 204

    row = _row(_detail(snapshot_id), share)
    assert (row["price"], row["price_origin"], row["price_date"]) == (
        "100.00000000",
        "moex",
        "2026-01-02",
    )
