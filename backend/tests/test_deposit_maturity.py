"""Maturity date on deposit positions: API rules and the database constraint."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.main import app
from app.models import Position
from app.schemas.enums import AssetClass

client = TestClient(app)

NOT_A_DEPOSIT = "Only deposits have a maturity date"


def _create(asset_class: str = "deposit", **extra: object) -> dict:
    payload = {"name": "Test position", "asset_class": asset_class, "ccy": "RUB"} | extra
    response = client.post("/api/positions", json=payload)
    assert response.status_code == 201, response.text
    return response.json()


def _get(position: dict) -> dict:
    return client.get(f"/api/positions/{position['id']}").json()


def _patch(position: dict, **changes: object):
    return client.patch(f"/api/positions/{position['id']}", json=changes)


@pytest.mark.parametrize("date", ["2031-03-15", "2001-01-31"])  # past dates are accepted
def test_create_deposit_with_a_date(date: str) -> None:
    position = _create(maturity_date=date)
    assert position["maturity_date"] == date
    assert _get(position)["maturity_date"] == date
    assert client.get("/api/positions").json()[0]["maturity_date"] == date


def test_deposit_date_is_optional() -> None:
    assert _create()["maturity_date"] is None


def test_create_non_deposit_with_a_date_is_rejected() -> None:
    response = client.post(
        "/api/positions",
        json={"name": "Card", "asset_class": "bank_cash", "ccy": "RUB"}
        | {"maturity_date": "2031-03-15"},
    )
    assert response.status_code == 422
    assert response.json()["detail"] == NOT_A_DEPOSIT
    assert client.get("/api/positions").json() == []


def test_null_date_is_allowed_on_any_class() -> None:
    position = _create("cash", maturity_date=None)
    response = _patch(position, maturity_date=None)
    assert response.status_code == 200, response.text
    assert response.json()["maturity_date"] is None


def test_patch_sets_changes_and_clears_the_date() -> None:
    position = _create()
    assert _patch(position, maturity_date="2031-03-15").json()["maturity_date"] == "2031-03-15"
    assert _patch(position, name="Renamed").json()["maturity_date"] == "2031-03-15"
    assert _patch(position, maturity_date="2001-01-31").json()["maturity_date"] == "2001-01-31"
    assert _patch(position, maturity_date=None).json()["maturity_date"] is None
    assert _get(position)["maturity_date"] is None


def test_patch_date_on_non_deposit_is_rejected() -> None:
    position = _create("cash")
    response = _patch(position, name="Renamed", maturity_date="2031-03-15")
    assert response.status_code == 422
    assert response.json()["detail"] == NOT_A_DEPOSIT
    assert _get(position)["name"] == "Test position"


@pytest.mark.parametrize("extra", [{}, {"maturity_date": None}])
def test_reclassifying_a_deposit_clears_the_date(extra: dict) -> None:
    position = _create(maturity_date="2031-03-15")
    response = _patch(position, asset_class="bank_cash", **extra)
    assert response.status_code == 200, response.text
    assert response.json()["maturity_date"] is None
    assert _get(position)["maturity_date"] is None


def test_reclassifying_a_deposit_and_sending_a_date_is_rejected() -> None:
    position = _create(maturity_date="2031-03-15")
    response = _patch(position, asset_class="bank_cash", maturity_date="2032-03-15")
    assert response.status_code == 422
    assert response.json()["detail"] == NOT_A_DEPOSIT
    assert _get(position)["asset_class"] == "deposit"
    assert _get(position)["maturity_date"] == "2031-03-15"


def test_reclassifying_to_deposit_with_a_date_in_one_patch() -> None:
    position = _create("bank_cash")
    response = _patch(position, asset_class="deposit", maturity_date="2031-03-15")
    assert response.status_code == 200, response.text
    assert response.json()["asset_class"] == "deposit"
    assert response.json()["maturity_date"] == "2031-03-15"


def test_database_refuses_a_date_on_a_non_deposit(session: Session) -> None:
    session.add(
        Position(name="Card", asset_class=AssetClass.CASH, ccy="RUB", maturity_date="2031-03-15")
    )
    with pytest.raises(IntegrityError, match="ck_positions_maturity_date_only_on_deposits"):
        session.flush()
