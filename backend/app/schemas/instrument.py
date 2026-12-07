from pydantic import BaseModel, ConfigDict

from app.schemas.common import CurrencyCode, Money
from app.schemas.enums import AssetClass, PriceSource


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


class InstrumentUpdate(BaseModel):
    """Partial update: only fields that are sent are changed.

    Changing `ccy` also changes the currency of every position on this instrument from now
    on (past snapshot items keep theirs) and of their rows in the open check-in draft.
    """

    name: str | None = None
    ticker: str | None = None
    isin: str | None = None
    ccy: CurrencyCode | None = None
    face_value: Money | None = None
    price_source: PriceSource | None = None
    external_id: str | None = None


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
