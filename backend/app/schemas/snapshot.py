import datetime as dt

from pydantic import BaseModel, Field, model_validator

from app.schemas.common import CurrencyCode, FxRate, Money, Price, Quantity, ReturnPct
from app.schemas.enums import (
    AssetClass,
    PriceOrigin,
    PriceRefreshStatus,
    PriceSource,
    SnapshotIssueCode,
    SnapshotSource,
    SnapshotStatus,
)


class SnapshotTotals(BaseModel):
    """Computed from snapshot items on read, never stored.

    Values are signed as the bank shows them: liabilities are negative.
    net_worth_base = assets_base + liabilities_base.
    """

    assets_base: Money
    liabilities_base: Money
    net_worth_base: Money


class SnapshotSummary(BaseModel):
    id: int
    date: dt.date
    status: SnapshotStatus
    source: SnapshotSource
    note: str | None = None
    totals: SnapshotTotals


class SnapshotItemRead(BaseModel):
    id: int
    position_id: int | None
    """None for legacy_import items, which exist only per asset class."""
    position_name: str | None
    asset_class: AssetClass
    qty: Quantity | None
    price: Price | None
    ccy: CurrencyCode
    fx_rate: FxRate
    value_ccy: Money
    """The balance; for a receivable the full amount owed, whatever its return_pct."""
    value_base: Money
    """value_ccy x fx_rate x return_pct / 100, rounded half-up to the kopeck."""
    return_pct: ReturnPct
    """The share of a receivable counted in this week; 100 for every other class. Copied from the
    position when the row is written; a reopened week keeps its own until the position's
    return_pct is sent again."""
    in_invest_portfolio: bool
    """Whether this row counts towards the investment portfolio in this week. Copied from the
    position when the row is written in a check-in draft (and follows a later change of the
    position's flag while the draft is open); final and reopened weeks keep their own value.
    Always false for per-class items (no position), including legacy_import ones; position-level
    imported weeks carry real flags."""
    price_origin: PriceOrigin | None
    """Where the price came from (phase 5); null for balance classes and per-class items. A draft
    starts with `carried`; an upsert that changes the price sets `manual` (a quantity-only change
    keeps the origin); a refresh sets the source or `face_value`."""
    price_date: dt.date | None
    """The quote's own date (e.g. Friday for a Saturday week); null for carried-over prices of
    the first weeks, manual prices and balance rows."""


class AssetClassTotal(BaseModel):
    asset_class: AssetClass
    value_base: Money


class CurrencyTotal(BaseModel):
    ccy: CurrencyCode
    value_ccy: Money
    """Receivables count with their return_pct here too, so it matches value_base."""
    value_base: Money


class SnapshotIssue(BaseModel):
    """Computed on read; warnings never block finalizing."""

    code: SnapshotIssueCode
    position_id: int | None
    message: str
    """Human-readable text. Amounts are in the base currency, rounded half-up to whole units:
    "-₽1,235", "+₽150,000 (₽0 to ₽150,000)"."""


class SnapshotDetail(SnapshotSummary):
    items: list[SnapshotItemRead]
    by_asset_class: list[AssetClassTotal]
    by_currency: list[CurrencyTotal]
    issues: list[SnapshotIssue]
    previous_id: int | None
    """The previous final snapshot (by date), for week-over-week comparison."""
    reopened: bool
    """True for a draft that is a reopened final snapshot: rows keep their own asset class,
    and discarding cancels the edit instead of deleting the week. False otherwise."""


class SnapshotCreate(BaseModel):
    """Start a weekly check-in: a draft copied from the latest final snapshot."""

    date: dt.date
    note: str | None = None


class SnapshotUpdate(BaseModel):
    """Partial update of a check-in draft: only fields that are sent are changed."""

    date: dt.date | None = None
    """Omit to keep the date; an explicit null is rejected (a snapshot always has a date)."""
    note: str | None = None

    @model_validator(mode="after")
    def _date_not_null(self) -> "SnapshotUpdate":
        if "date" in self.model_fields_set and self.date is None:
            raise ValueError("date cannot be null; omit it to keep the current date")
        return self


class SnapshotItemInput(BaseModel):
    """One row of the check-in table.

    Securities and crypto (share, bond, fund, crypto) send `qty` and `price`; the server
    computes value_ccy = qty x price. Every other class sends `value_ccy` (the balance).
    The server looks up the FX rate for the snapshot date and computes value_base.
    """

    position_id: int
    qty: Quantity | None = None
    price: Price | None = None
    value_ccy: Money | None = None


class SnapshotReopen(BaseModel):
    reason: str = Field(min_length=1)


class PriceRefreshRequest(BaseModel):
    """Body of POST /api/snapshots/{id}/prices/refresh (phase 5)."""

    position_ids: list[int] | None = None
    """None = every eligible row: priced classes whose instrument has a price source other than
    manual and whose price_origin is not manual. Listed rows are refreshed even when manual
    ("use auto price")."""


class PriceRefreshRow(BaseModel):
    """What the refresh did to one priced row of the draft."""

    position_id: int
    status: PriceRefreshStatus
    source: PriceSource | None
    """The instrument's price source (null for no_source)."""
    price: Price | None
    """The row's price after the refresh (in the row's currency)."""
    price_date: dt.date | None
    message: str | None
    """Why a row failed, or a note such as "converted from RUB at 100.5"."""


class PriceRefreshResult(BaseModel):
    """Rules: a quote must be in the row's currency; a RUB quote for a non-RUB row is converted
    with the row's own fx_rate (price / fx_rate, half-up to 8 places); any other mismatch fails
    the row. A MOEX bond with no trade in the 14-day window is valued at its MOEX face value
    (origin face_value). Quotes are cached per (instrument, snapshot date, source). One source
    failing never blocks the others; per-row failures keep the stored price."""

    snapshot: SnapshotDetail
    rows: list[PriceRefreshRow]
