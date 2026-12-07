import datetime as dt

from pydantic import BaseModel, ConfigDict

from app.schemas.common import CurrencyCode, FxRate
from app.schemas.enums import FxSource


class FxRateInput(BaseModel):
    ccy: CurrencyCode
    rate_to_base: FxRate
    """Rubles per 1 unit of `ccy`."""


class FxRateRead(FxRateInput):
    model_config = ConfigDict(from_attributes=True)

    date: dt.date
    source: FxSource


class FxRatePoint(BaseModel):
    date: dt.date
    rate_to_base: FxRate
    """Rubles per 1 unit of the requested currency, used for that snapshot date."""
    rate_date: dt.date
    """The date the rate actually belongs to. Differs from `date` when no rate exists for
    that date and the CBR couldn't supply one: the point is then approximate."""
    source: FxSource
    """Source of the rate row that was used (for an approximate point, that row's source)."""
