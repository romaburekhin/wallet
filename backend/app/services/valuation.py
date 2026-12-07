from decimal import ROUND_HALF_UP, Decimal

KOPECK = Decimal("0.01")
MONEY_SCALE = Decimal("0.0001")


def quantize_money(value: Decimal) -> Decimal:
    """Round to the 4 decimals of the NUMERIC(20,4) money columns."""
    return value.quantize(MONEY_SCALE, rounding=ROUND_HALF_UP)


def value_ccy_of(
    *, qty: Decimal | None = None, price: Decimal | None = None, balance: Decimal | None = None
) -> Decimal:
    """`qty x price` for securities and crypto, otherwise the entered balance."""
    if qty is not None:
        if price is None:
            # An empty price is only acceptable for an empty holding.
            if qty == 0:
                return Decimal(0)
            raise ValueError("price is required when qty is set")
        return quantize_money(qty * price)
    if balance is None:
        raise ValueError("either qty and price or balance is required")
    return quantize_money(balance)


def value_base_of(value_ccy: Decimal, fx_rate: Decimal) -> Decimal:
    """Convert to the base currency. Rounding to kopecks happens here and only here."""
    if fx_rate <= 0:
        raise ValueError("fx_rate must be positive")
    return (value_ccy * fx_rate).quantize(KOPECK, rounding=ROUND_HALF_UP)
