import datetime as dt

from pydantic import BaseModel, ConfigDict

from app.schemas.common import CurrencyCode, Money
from app.schemas.enums import AssetClass, BondDateKind, PriceSource


class InstrumentBase(BaseModel):
    asset_class: AssetClass
    ticker: str
    isin: str | None = None
    name: str
    ccy: CurrencyCode
    face_value: Money | None = None
    price_source: PriceSource = PriceSource.MANUAL
    external_id: str | None = None


class InstrumentCreate(InstrumentBase):
    pass


class InstrumentRead(InstrumentBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    maturity_date: dt.date | None = None
    """Bonds only, like every date below. Null when unknown or perpetual."""
    put_date: dt.date | None = None
    """The nearest date the holder may sell the bond back to the issuer."""
    call_date: dt.date | None = None
    """The nearest date the issuer may redeem the bond early."""
    dates_manual: bool = False
    """True once a date was typed by hand: a price refresh then leaves all three dates alone.
    False: a MOEX-priced bond takes them from MOEX on every price refresh."""
    next_date: dt.date | None = None
    """Computed on read: the earliest of the three dates that is today or later (Moscow time).
    When none is, a past maturity_date (the bond is redeemed); else null."""
    next_date_kind: BondDateKind | None = None
    """What `next_date` is; null with it. On equal dates maturity wins, then put."""


class InstrumentUpdate(BaseModel):
    """Partial update: only fields that are sent are changed.

    Changing `ccy` also changes the currency of every position on this instrument from now
    on (past snapshot items keep theirs) and of their rows in the open check-in draft.

    Sending any of the three bond dates (null clears it) sets `dates_manual`, unless the same
    request sends `dates_manual` itself. `dates_manual: false` hands the dates back to the next
    price refresh. 422 for a non-null date on an instrument that is not a bond.
    Pointing a bond at another security clears dates that were not typed by hand; switching
    it to a manual price keeps them.
    """

    name: str | None = None
    ticker: str | None = None
    isin: str | None = None
    ccy: CurrencyCode | None = None
    face_value: Money | None = None
    price_source: PriceSource | None = None
    external_id: str | None = None
    maturity_date: dt.date | None = None
    put_date: dt.date | None = None
    call_date: dt.date | None = None
    dates_manual: bool | None = None
    """Omit to leave it to the rule above; an explicit null is rejected."""


class PriceSourceSuggestionRequest(BaseModel):
    """What is known about an instrument (saved or about to be created)."""

    asset_class: AssetClass
    ticker: str
    isin: str | None = None
    ccy: CurrencyCode
    external_id: str | None = None
    """For crypto: the CoinGecko id to verify."""


class PriceSourceSuggestion(BaseModel):
    """Where the price of such an instrument can come from, by the phase 5 mapping rules:
    crypto → coingecko when the id exists on CoinGecko; bonds → moex when the ISIN (or the ticker)
    is found on MOEX, with MOEX's face value; RUB shares and funds → moex when the ticker is found
    on MOEX; USD shares → yahoo with the ticker (never looked up on MOEX); anything else →
    manual. Nothing is saved; the client applies the suggestion through the usual PATCH/POST."""

    price_source: PriceSource
    external_id: str | None
    face_value: Money | None = None
    reason: str
    """Human-readable, e.g. "ISIN found on MOEX" or "US share, priced from NYSE/NASDAQ"."""
