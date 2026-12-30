from decimal import Decimal
from typing import Annotated

from pydantic import Field, PlainSerializer, StringConstraints


def _plain_decimal(value: Decimal) -> str:
    """Fixed-point string, never scientific: Decimal("1.2E-7") -> "0.00000012"."""
    return format(value, "f")


# Money and quantities are Decimal end to end. In JSON responses they are serialized as
# fixed-point strings (e.g. "1234.5600") so the frontend never sees a lossy float or an
# exponent like "0E-8".
_AsPlainString = PlainSerializer(_plain_decimal, return_type=str, when_used="json")

Money = Annotated[Decimal, Field(max_digits=20, decimal_places=4), _AsPlainString]
Price = Annotated[Decimal, Field(max_digits=24, decimal_places=8), _AsPlainString]
"""Price per unit: 8 places, small-coin crypto trades far below a kopeck."""
Quantity = Annotated[Decimal, Field(max_digits=24, decimal_places=8), _AsPlainString]
FxRate = Annotated[Decimal, Field(gt=0, max_digits=20, decimal_places=8), _AsPlainString]
CurrencyCode = Annotated[str, StringConstraints(min_length=3, max_length=3, pattern=r"^[A-Z]{3}$")]
Ratio = Annotated[Decimal, Field(max_digits=12, decimal_places=6), _AsPlainString]
"""A fraction (0.15 = 15%): plan rates, tax factors, yields. 6 decimal places."""
ReturnPct = Annotated[int, Field(ge=0, le=100)]
"""How likely a receivable is to come back, in whole percent. 100 for every other class."""
