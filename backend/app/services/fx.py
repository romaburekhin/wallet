import datetime as dt
from collections.abc import Mapping
from decimal import Decimal


class MissingFxRate(Exception):
    """No FX rate for a currency on a date. Never defaulted to 1."""

    def __init__(self, ccy: str, date: dt.date) -> None:
        self.ccy = ccy
        self.date = date
        super().__init__(f"No FX rate for {ccy} on {date.isoformat()}")


def require_rate(
    rates: Mapping[str, Decimal], ccy: str, date: dt.date, base_ccy: str = "RUB"
) -> Decimal:
    """Rate `ccy -> base` for `date`. The base currency is 1 by definition; anything else must
    be present in `rates`, otherwise `MissingFxRate` is raised."""
    if ccy == base_ccy:
        return Decimal(1)
    rate = rates.get(ccy)
    if rate is None:
        raise MissingFxRate(ccy, date)
    return rate
