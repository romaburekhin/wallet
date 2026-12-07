"""PATCH /api/snapshots/{id}: change a check-in draft's date and/or note."""

import datetime as dt
from decimal import Decimal

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.main import app
from app.models import FxRate, Snapshot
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
    _share,
    _upsert,
)

client = TestClient(app)


def _patch(snapshot_id: int, **body: object):
    return client.patch(f"/api/snapshots/{snapshot_id}", json=body)


def _rates(date: str) -> dict[str, dict]:
    return {r["ccy"]: r for r in client.get("/api/fx-rates", params={"date": date}).json()}


def test_date_change_revalues_rows_at_new_rates(fx_provider: FakeFxProvider) -> None:
    usd = _position(name="Bank USD", ccy="USD")
    share = _share()
    cash = _position(name="Cash RUB")
    debt = _position(name="Loan", asset_class="liability")
    _put_rates(D1, USD="90")
    draft = _create(D1)
    _upsert(
        draft["id"],
        [
            {"position_id": cash["id"], "value_ccy": "500"},
            {"position_id": debt["id"], "value_ccy": "-200"},
            {"position_id": usd["id"], "value_ccy": "100"},
            {"position_id": share["id"], "qty": "3", "price": "10"},
        ],
    )
    before = _by_position(client.get(f"/api/snapshots/{draft['id']}").json())
    fx_provider.error = None
    fx_provider.rates = {"USD": Decimal("95")}

    response = _patch(draft["id"], date=D2, note="moved")
    assert response.status_code == 200, response.text
    detail = response.json()
    assert detail["date"] == D2
    assert detail["note"] == "moved"
    rows = _by_position(detail)
    assert rows[usd["id"]]["fx_rate"] == "95.00000000"
    assert rows[usd["id"]]["value_base"] == "9500.0000"
    assert rows[share["id"]]["value_base"] == "2850.0000"
    assert rows[cash["id"]]["value_base"] == "500.0000"
    assert rows[debt["id"]]["value_base"] == "-200.0000"
    assert rows[debt["id"]]["fx_rate"] == "1.00000000"
    assert set(rows) == set(before)
    for pid, row in rows.items():
        for field in ("qty", "price", "value_ccy", "ccy", "asset_class"):
            assert row[field] == before[pid][field]
    assert _rates(D2)["USD"]["source"] == "cbr"
    # Rates stored for the old date are left alone.
    assert _rates(D1)["USD"]["rate_to_base"] == "90.00000000"


def test_cbr_down_copies_latest_rates() -> None:
    usd = _position(name="Bank USD", ccy="USD")
    _put_rates(D1, USD="90")
    draft = _create(D1)
    _upsert(draft["id"], [{"position_id": usd["id"], "value_ccy": "10"}])

    response = _patch(draft["id"], date=D2)
    assert response.status_code == 200, response.text
    assert _rates(D2)["USD"]["source"] == "manual"
    assert _by_position(response.json())[usd["id"]]["value_base"] == "900.0000"


def test_rates_already_stored_for_the_new_date_are_kept(fx_provider: FakeFxProvider) -> None:
    usd = _position(name="Bank USD", ccy="USD")
    _put_rates(D1, USD="90")
    _put_rates(D2, USD="99")
    draft = _create(D1)
    _upsert(draft["id"], [{"position_id": usd["id"], "value_ccy": "10"}])
    fx_provider.error = None
    fx_provider.rates = {"USD": Decimal("50")}

    response = _patch(draft["id"], date=D2)
    assert response.status_code == 200, response.text
    assert _by_position(response.json())[usd["id"]]["value_base"] == "990.0000"
    assert _rates(D2)["USD"]["source"] == "manual"


def test_missing_rate_is_422_and_rolls_back(session: Session) -> None:
    usd = _position(name="Bank USD", ccy="USD")
    _put_rates(D1, USD="90")
    draft = _create(D1)
    _upsert(draft["id"], [{"position_id": usd["id"], "value_ccy": "10"}])

    # CBR is down and no rate exists before this date to copy.
    response = _patch(draft["id"], date="2025-01-01", note="x")
    assert response.status_code == 422, response.text
    detail = client.get(f"/api/snapshots/{draft['id']}").json()
    assert detail["date"] == D1
    assert detail["note"] is None
    assert _by_position(detail)[usd["id"]]["value_base"] == "900.0000"
    assert (
        list(session.scalars(select(FxRate.date).where(FxRate.date == dt.date(2025, 1, 1)))) == []
    )


def test_note_only_makes_no_cbr_call(fx_provider: FakeFxProvider) -> None:
    _position()
    draft = _create(D1)
    calls_before = len(fx_provider.calls)

    response = _patch(draft["id"], note="hello")
    assert response.status_code == 200, response.text
    assert response.json()["note"] == "hello"
    assert response.json()["date"] == D1
    # Same date as now is also a no-op for rates.
    assert _patch(draft["id"], date=D1).status_code == 200
    assert len(fx_provider.calls) == calls_before


def test_null_note_clears_it() -> None:
    _position()
    draft = _create(D1, note="old")
    response = _patch(draft["id"], note=None)
    assert response.status_code == 200, response.text
    assert response.json()["note"] is None


def test_final_snapshot_is_409(fx_provider: FakeFxProvider) -> None:
    _position()
    final = _create(D1)
    _finalize(final["id"])
    calls_before = len(fx_provider.calls)
    assert _patch(final["id"], date=D2).status_code == 409
    assert _patch(final["id"], note="x").status_code == 409
    assert len(fx_provider.calls) == calls_before


def test_reopened_week_is_409(fx_provider: FakeFxProvider) -> None:
    _position()
    week = _create(D1)
    _finalize(week["id"])
    reopened = client.post(f"/api/snapshots/{week['id']}/reopen", json={"reason": "typo"})
    assert reopened.status_code == 200
    calls_before = len(fx_provider.calls)
    assert _patch(week["id"], date=D2).status_code == 409
    assert _patch(week["id"], note="x").status_code == 409
    assert len(fx_provider.calls) == calls_before


def test_date_taken_by_another_snapshot_is_409(fx_provider: FakeFxProvider) -> None:
    _position()
    first = _create(D1)
    _finalize(first["id"])
    draft = _create(D3)
    calls_before = len(fx_provider.calls)
    assert _patch(draft["id"], date=D1).status_code == 409
    assert len(fx_provider.calls) == calls_before


def test_date_not_after_latest_final_is_409(fx_provider: FakeFxProvider) -> None:
    _position()
    first = _create(D2)
    _finalize(first["id"])
    draft = _create(D3)
    calls_before = len(fx_provider.calls)
    assert _patch(draft["id"], date="2026-01-05").status_code == 409
    assert _patch(draft["id"], date=D2).status_code == 409
    assert len(fx_provider.calls) == calls_before


def test_draft_may_move_to_a_date_after_the_latest_final() -> None:
    _position()
    first = _create(D1)
    _finalize(first["id"])
    draft = _create(D2)
    response = _patch(draft["id"], date=D3)
    assert response.status_code == 200, response.text
    assert response.json()["date"] == D3


def test_unknown_snapshot_is_404() -> None:
    assert _patch(9999, note="x").status_code == 404


def test_failed_patch_leaves_the_date_unchanged(session: Session) -> None:
    _position()
    first = _create(D1)
    _finalize(first["id"])
    draft = _create(D3)
    assert _patch(draft["id"], date=D1).status_code == 409
    assert session.scalar(select(Snapshot.date).where(Snapshot.id == draft["id"])).isoformat() == D3


def test_explicit_null_date_is_rejected() -> None:
    import pydantic
    import pytest as _pytest

    from app.schemas.snapshot import SnapshotUpdate

    with _pytest.raises(pydantic.ValidationError):
        SnapshotUpdate.model_validate({"date": None})
    assert SnapshotUpdate.model_validate({"note": None}).note is None
