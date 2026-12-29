from datetime import date, datetime

from pydantic import BaseModel, ConfigDict

from app.schemas.common import CurrencyCode
from app.schemas.enums import AssetClass


class PositionBase(BaseModel):
    name: str
    asset_class: AssetClass
    ccy: CurrencyCode
    institution: str | None = None
    instrument_id: int | None = None
    counterparty: str | None = None
    in_invest_portfolio: bool = False
    """Default for this position's rows in new check-ins. Changing it updates the open draft's
    row too, a reopened week included; final weeks keep the value their rows were saved with."""
    comment: str | None = None
    maturity_date: date | None = None
    """Deposits only: when the deposit ends, typed by hand. Null when unknown or open-ended (a
    savings account). A current fact about the position, not part of any snapshot."""


class PositionCreate(PositionBase):
    in_invest_portfolio: bool | None = None
    """Omit (or null) to apply the default rule: all bonds, plus deposits and shares in RUB."""


class PositionUpdate(BaseModel):
    """Partial update: only fields that are sent are changed.

    `asset_class` reclassifies the position from now on; past snapshot items keep their class.
    `ccy` changes the currency from now on (past snapshot items keep theirs); it is meant for
    fixing a wrong currency label, so the open check-in draft's row keeps its number and is
    revalued at the new currency's rate. Securities and crypto take their currency from the
    instrument: changing `ccy` here for them is a 422 (PATCH the instrument instead).

    `maturity_date`: null clears it. 422 for a non-null date when the resulting class is not
    `deposit` (the same on create). Reclassifying a deposit to another class clears its date.
    """

    name: str | None = None
    asset_class: AssetClass | None = None
    ccy: CurrencyCode | None = None
    institution: str | None = None
    instrument_id: int | None = None
    counterparty: str | None = None
    in_invest_portfolio: bool | None = None
    is_active: bool | None = None
    comment: str | None = None
    maturity_date: date | None = None


class PositionRead(PositionBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    is_active: bool
    created_at: datetime
