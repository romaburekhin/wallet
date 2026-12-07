from decimal import Decimal

import pytest
from pydantic import BaseModel

from app.schemas.common import FxRate, Money, Quantity


class _Row(BaseModel):
    money: Money
    qty: Quantity
    rate: FxRate


@pytest.mark.parametrize(
    ("qty", "expected"),
    [
        (Decimal("0E-8"), "0.00000000"),
        (Decimal("1.2E-7"), "0.00000012"),
        (Decimal("0.04018000"), "0.04018000"),
        (Decimal("1E+3"), "1000"),
    ],
)
def test_decimals_serialize_fixed_point(qty: Decimal, expected: str) -> None:
    row = _Row(money=Decimal("-0.5000"), qty=qty, rate=Decimal("92.12345678"))
    payload = row.model_dump(mode="json")
    assert payload == {"money": "-0.5000", "qty": expected, "rate": "92.12345678"}
