import datetime as dt

from pydantic import BaseModel

from app.schemas.common import Money
from app.schemas.enums import AssetClass, FactSource
from app.schemas.snapshot import AssetClassTotal


class AssetClassHistoryPoint(BaseModel):
    snapshot_id: int
    date: dt.date
    by_asset_class: list[AssetClassTotal]
    """Every class present in that snapshot, value_base in the base currency. Legacy
    spreadsheet weeks have `receivable` as one netted line (no separate liability)."""


class InvestPortfolioPoint(BaseModel):
    """One point of the investment-portfolio line, value in the base currency."""

    date: dt.date
    value_base: Money
    source: FactSource
    """`snapshot`: a final check-in week, the sum of value_base of its rows flagged
    in_invest_portfolio (weeks with no rows, or with any row without a position, i.e. per-class
    spreadsheet weeks, are skipped). `manual`: a month's portfolio_fact from the plan, dated at
    the last final snapshot of that month (any source), or the month's last day when there is
    none. A month with a manual fact shows only that point, the same precedence as plan vs
    actual."""


class InvestAsset(BaseModel):
    """One asset of the investment portfolio: an instrument (every position on it, across
    institutions, grouped by the position's current instrument) or, for a position without an
    instrument (deposits, cash), that single position."""

    key: str
    """`instrument:{id}` or `position:{id}`."""
    name: str
    """The instrument's name, or the position's name."""
    ticker: str | None
    """The instrument's ticker; null for a position."""
    asset_class: AssetClass
    """The instrument's (or position's) current class, for grouping and labels."""


class InvestAssetValue(BaseModel):
    key: str
    asset_class: AssetClass
    """The class the rows were saved with in that week."""
    value_base: Money


class InvestAssetWeek(BaseModel):
    snapshot_id: int
    date: dt.date
    assets: list[InvestAssetValue]
    """The week's rows flagged in_invest_portfolio, value_base summed per (key, asset_class).
    Empty when nothing is flagged that week."""


class InvestAssetHistory(BaseModel):
    assets: list[InvestAsset]
    """Every key that appears in `weeks`, once."""
    weeks: list[InvestAssetWeek]
    """Every final week that has rows, all with a position, oldest first: the weeks behind the
    `snapshot` points of /history/invest-portfolio, also in months where that endpoint shows a
    manual fact instead. Per-class spreadsheet weeks and manual facts have no per-asset data."""
