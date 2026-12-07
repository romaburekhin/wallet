import datetime as dt
from typing import Annotated

from pydantic import BaseModel, Field

from app.schemas.common import Money, Ratio
from app.schemas.enums import FactSource

Year = Annotated[int, Field(ge=2000, le=2100)]
Month = Annotated[int, Field(ge=1, le=12)]


class PlanParams(BaseModel):
    """A year's plan, as in the `Invest portfolio` / `2027` sheets.

    Month m: start(1) = start_value, start(m) = end(m-1);
    interest(m) = start(m) * annual_rate / 12 * tax_factor;
    end(m) = start(m) + contribution(m) + interest(m).
    """

    start_value: Money
    """Planned portfolio value on January 1 (base currency)."""
    annual_rate: Annotated[Ratio, Field(ge=0, le=1)]
    """Planned yearly return as a fraction: 0.15 = 15%. Between 0 and 1."""
    tax_factor: Annotated[Ratio, Field(ge=0, le=1)]
    """Share of the interest kept after tax: 1 = no tax, 0.85 = 15% tax. Between 0 and 1."""
    monthly_contribution: Money
    """Default planned contribution for every month; a month may override it."""


class PlanRead(PlanParams):
    year: Year


class PlanMonthUpdate(BaseModel):
    """Full replace of one month's inputs: send all of them, null clears a value. Interest
    received is not an input: it is the sum of the month's interest entries."""

    contribution: Money | None = None
    """Planned contribution for this month; null = the plan's monthly_contribution."""
    portfolio_fact: Money | None = None
    """Actual portfolio value typed in (e.g. imported from the spreadsheet for months before the
    app); null = take it from the snapshots."""


class PlanMonthRow(BaseModel):
    month: Month
    plan_start: Money
    contribution: Money
    contribution_overridden: bool
    """True when the month has its own contribution (an override), even if it equals the default."""
    plan_interest: Money
    plan_end: Money

    portfolio_fact: Money | None
    """Manual value if set; otherwise the investment portfolio (value_base of the rows flagged
    `in_invest_portfolio` in that week, summed) in the last final snapshot dated in this month.
    Null when neither exists, or when that snapshot is a per-class spreadsheet week."""
    portfolio_fact_source: FactSource | None
    fact_date: dt.date | None
    """Date of the snapshot used when the source is `snapshot`."""
    portfolio_diff: Money | None
    """portfolio_fact - plan_end, from the unrounded plan_end (may differ from the displayed
    values by 0.0001). Totals likewise are rounded exact sums, not sums of rounded rows."""

    interest_fact: Money | None
    """Sum of `value_base` of the interest entries dated in this month; null when there are
    none (0 when they sum to 0)."""
    interest_diff: Money | None
    """interest_fact - plan_interest."""
    annualized_yield: Ratio | None
    """interest_fact / previous month's portfolio_fact * 12 (January uses December of the
    previous year by the same rule). Null when either is missing, the divisor is zero, or the
    result does not fit a Ratio (a typo-sized divisor)."""


class PlanVsActual(BaseModel):
    plan: PlanRead
    months: list[PlanMonthRow]
    """Always 12 rows, January first."""
    total_contributions: Money
    total_plan_interest: Money
    total_interest_fact: Money
    """Sum of the months that have an interest fact."""
    latest_fact_month: Month | None
    """The last month with a portfolio fact: the "today" point for the dashboard card."""
