"""Interest received as entries by category (spec: 2026-11-29-interest-entries-design.md).

A month's interest received on the Plan page is the sum of its entries' `value_base`; it is never
stored. Income categories are user data (a table), unlike the fixed vocabularies in `enums.py`.
"""

import datetime as dt
from typing import Annotated

from pydantic import BaseModel, Field, StringConstraints

from app.schemas.common import CurrencyCode, FxRate, Money
from app.schemas.enums import SuggestedRateSource

CategoryName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]


class IncomeCategoryCreate(BaseModel):
    name: CategoryName
    """Unique, compared case-insensitively after trimming: " coupons " clashes with "Coupons"
    (409)."""
    default_ccy: CurrencyCode
    """The currency a new entry in this category starts with. 422 when the currency is unknown."""


class IncomeCategoryRead(BaseModel):
    id: int
    name: str
    default_ccy: str
    entry_count: int
    """Number of entries in this category, all years."""


class InterestEntryWrite(BaseModel):
    """Create or full replace of one payout.

    422 when: the currency is foreign and `rate` is null; the currency is the base currency and
    `rate` is set; the category or the currency is unknown.
    """

    date: dt.date
    """The payout date; its year and month decide which plan month it counts in."""
    category_id: int
    amount: Money
    """In `ccy`. May be negative (a correction) or zero."""
    ccy: CurrencyCode
    rate: FxRate | None = None
    """Units of the base currency per one unit of `ccy`: the bank's rate, typed in (prefilled
    from GET /interest-entries/suggested-rate). Null for the base currency."""
    note: Annotated[str, StringConstraints(max_length=500)] | None = None


class InterestEntryRead(BaseModel):
    id: int
    date: dt.date
    category_id: int
    category_name: str
    amount: Money
    ccy: str
    rate: FxRate | None
    value_base: Money
    """amount x rate rounded half up to 4 places (amount itself for the base currency)."""
    note: str | None
    """Free text; for an entry made from a spreadsheet month, the formula it was typed as."""


class SuggestedRate(BaseModel):
    """The rate to prefill for a new entry in `ccy` dated `date`. Looked up in this order: the
    latest entry in `ccy` dated on or before `date` (by date, then id); the stored FX rate for
    `ccy` on or before `date`; the earliest entry in `ccy` after `date`."""

    rate: FxRate
    source: SuggestedRateSource


class InterestSummaryRow(BaseModel):
    category_id: int
    category_name: str
    months: Annotated[list[Money | None], Field(min_length=12, max_length=12)]
    """Sum of `value_base` per month, January first; null for a month without entries."""
    total: Money


class InterestSummary(BaseModel):
    """Interest received by category for one year. Only categories with entries in that year;
    rows sorted by `total` descending, then by name."""

    year: int
    rows: list[InterestSummaryRow]
    month_totals: Annotated[list[Money | None], Field(min_length=12, max_length=12)]
    """Sum per month over all categories; null for a month without entries."""
    total: Money
