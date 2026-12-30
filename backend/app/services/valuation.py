from decimal import ROUND_HALF_UP, Decimal, localcontext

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


def value_base_of(value_ccy: Decimal, fx_rate: Decimal, return_pct: int) -> Decimal:
    """`value_ccy x fx_rate x return_pct / 100` in the base currency.

    `return_pct` is the counted share of a receivable and 100 for every other class. The product
    is exact and rounding to kopecks happens here and only here.
    """
    if fx_rate <= 0:
        raise ValueError("fx_rate must be positive")
    with localcontext() as context:
        context.prec = 60  # NUMERIC(20,4) x NUMERIC(20,8) x 100 does not fit the default 28
        return (value_ccy * fx_rate * return_pct / 100).quantize(KOPECK, rounding=ROUND_HALF_UP)
