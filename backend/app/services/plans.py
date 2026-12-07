"""Plan vs actual: the planned path of a year and the actual values next to it.

Everything is computed on demand from the plan's parameters, the month inputs and the final
snapshots; nothing derived is stored. The planned chain runs in exact `Decimal` at full
precision (one 12-month chain cannot lose a digit under the context below) and is quantized
only when the response rows are built: `Money` to 4 places, `Ratio` to 6, half up.
"""

import datetime as dt
from collections.abc import Mapping
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal, localcontext

from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from app.models import Plan, PlanMonth, Snapshot, SnapshotItem
from app.schemas.enums import FactSource, SnapshotStatus
from app.schemas.plan import (
    PlanMonthRow,
    PlanMonthUpdate,
    PlanParams,
    PlanRead,
    PlanVsActual,
)
from app.services.errors import NotFound, ValidationFailed
from app.services.interest import month_interest

MONEY_STEP = Decimal("0.0001")
RATIO_STEP = Decimal("0.000001")
# Largest magnitudes the Money (20, 4) and Ratio (12, 6) types can carry.
MONEY_LIMIT = Decimal(10) ** 16
RATIO_LIMIT = Decimal(10) ** 6
_PRECISION = 60  # digits for intermediate math: far above anything a 12-step chain needs

MONTHS = range(1, 13)


def money(value: Decimal) -> Decimal:
    return value.quantize(MONEY_STEP, rounding=ROUND_HALF_UP)


def ratio(value: Decimal) -> Decimal:
    return value.quantize(RATIO_STEP, rounding=ROUND_HALF_UP)


def money_or_none(value: Decimal) -> Decimal | None:
    """Money, or None when the value does not fit the type (a typo-sized input)."""
    rounded = money(value)
    return rounded if abs(rounded) < MONEY_LIMIT else None


def money_checked(value: Decimal) -> Decimal:
    """Money for a planned value: a plan too large to represent is a 422, not a 500."""
    rounded = money_or_none(value)
    if rounded is None:
        raise ValidationFailed("Plan values are too large to represent")
    return rounded


@dataclass(frozen=True)
class PlannedMonth:
    """One month of the planned path, unrounded."""

    month: int
    start: Decimal
    contribution: Decimal
    contribution_overridden: bool
    interest: Decimal
    end: Decimal


@dataclass(frozen=True)
class MonthInputs:
    contribution: Decimal | None = None
    interest_fact: Decimal | None = None
    portfolio_fact: Decimal | None = None


@dataclass(frozen=True)
class SnapshotFact:
    """Investment portfolio value of the last final snapshot of a calendar month."""

    value: Decimal
    date: dt.date


@dataclass(frozen=True)
class ActualValue:
    value: Decimal
    source: FactSource
    fact_date: dt.date | None


def planned_path(
    params: PlanParams, contribution_overrides: Mapping[int, Decimal]
) -> list[PlannedMonth]:
    """The 12 planned months, exact and unrounded."""
    months: list[PlannedMonth] = []
    with localcontext() as ctx:
        ctx.prec = _PRECISION
        start = params.start_value
        for month in MONTHS:
            override = contribution_overrides.get(month)
            contribution = params.monthly_contribution if override is None else override
            interest = start * params.annual_rate / 12 * params.tax_factor
            end = start + contribution + interest
            months.append(
                PlannedMonth(month, start, contribution, override is not None, interest, end)
            )
            start = end
    return months


def resolve_fact(manual: Decimal | None, snapshot: SnapshotFact | None) -> ActualValue | None:
    """A typed-in value wins; otherwise the snapshot value; otherwise nothing."""
    if manual is not None:
        return ActualValue(manual, FactSource.MANUAL, None)
    if snapshot is not None:
        return ActualValue(snapshot.value, FactSource.SNAPSHOT, snapshot.date)
    return None


def _yield(interest_fact: Decimal | None, previous: ActualValue | None) -> Decimal | None:
    if interest_fact is None or previous is None or previous.value == 0:
        return None
    with localcontext() as ctx:
        ctx.prec = _PRECISION
        value = ratio(interest_fact / previous.value * 12)
    return value if abs(value) < RATIO_LIMIT else None


def build_plan_vs_actual(
    year: int,
    params: PlanParams,
    inputs: Mapping[int, MonthInputs],
    snapshot_facts: Mapping[int, SnapshotFact],
    previous_december: ActualValue | None,
) -> PlanVsActual:
    """Pure assembly of the response.

    `inputs` and `snapshot_facts` are keyed by month (1-12); `previous_december` is the actual
    value of December of the previous year, resolved by the same rule (or None).
    """
    overrides = {m: i.contribution for m, i in inputs.items() if i.contribution is not None}
    path = planned_path(params, overrides)

    rows: list[PlanMonthRow] = []
    previous = previous_december
    total_contributions = Decimal(0)
    total_plan_interest = Decimal(0)
    total_interest_fact = Decimal(0)
    latest_fact_month: int | None = None
    with localcontext() as ctx:
        ctx.prec = _PRECISION
        for planned in path:
            month_inputs = inputs.get(planned.month, MonthInputs())
            fact = resolve_fact(month_inputs.portfolio_fact, snapshot_facts.get(planned.month))
            interest_fact = month_inputs.interest_fact
            yield_value = _yield(interest_fact, previous)
            rows.append(
                PlanMonthRow(
                    month=planned.month,
                    plan_start=money_checked(planned.start),
                    contribution=money_checked(planned.contribution),
                    contribution_overridden=planned.contribution_overridden,
                    plan_interest=money_checked(planned.interest),
                    plan_end=money_checked(planned.end),
                    portfolio_fact=None if fact is None else money(fact.value),
                    portfolio_fact_source=None if fact is None else fact.source,
                    fact_date=None if fact is None else fact.fact_date,
                    portfolio_diff=None
                    if fact is None
                    else money_or_none(fact.value - planned.end),
                    interest_fact=None if interest_fact is None else money(interest_fact),
                    interest_diff=(
                        None
                        if interest_fact is None
                        else money_or_none(interest_fact - planned.interest)
                    ),
                    annualized_yield=yield_value,
                )
            )
            total_contributions += planned.contribution
            total_plan_interest += planned.interest
            if interest_fact is not None:
                total_interest_fact += interest_fact
            if fact is not None:
                latest_fact_month = planned.month
            previous = fact

    return PlanVsActual(
        plan=PlanRead(year=year, **params.model_dump()),
        months=rows,
        total_contributions=money_checked(total_contributions),
        total_plan_interest=money_checked(total_plan_interest),
        total_interest_fact=money_checked(total_interest_fact),
        latest_fact_month=latest_fact_month,
    )


# --- database side ---------------------------------------------------------------------------


def _params_of(plan: Plan) -> PlanParams:
    return PlanParams(
        start_value=plan.start_value,
        annual_rate=plan.annual_rate,
        tax_factor=plan.tax_factor,
        monthly_contribution=plan.monthly_contribution,
    )


def read_of(plan: Plan) -> PlanRead:
    return PlanRead(year=plan.year, **_params_of(plan).model_dump())


def _month_span(year: int) -> tuple[dt.date, dt.date]:
    """First day of the previous December (needed for January's yield) and the year's end."""
    return dt.date(year - 1, 12, 1), dt.date(year + 1, 1, 1)


def snapshot_facts_by_month(
    session: Session, first: dt.date, end_exclusive: dt.date
) -> dict[tuple[int, int], SnapshotFact]:
    """Per (year, month) in [first, end_exclusive): the investment-portfolio value of the last
    final snapshot of that month. A month whose last snapshot has any item without a position
    (a per-class legacy week) is absent, with no partial sum, as is a month with no final
    snapshot."""
    finals: Select = (
        select(Snapshot.id, Snapshot.date)
        .where(
            Snapshot.status == SnapshotStatus.FINAL,
            Snapshot.date >= first,
            Snapshot.date < end_exclusive,
        )
        .order_by(Snapshot.date)
    )
    last_by_month: dict[tuple[int, int], tuple[int, dt.date]] = {}
    for snapshot_id, date in session.execute(finals):
        last_by_month[(date.year, date.month)] = (snapshot_id, date)  # ascending: last one wins
    if not last_by_month:
        return {}

    ids = [snapshot_id for snapshot_id, _ in last_by_month.values()]
    sums = {
        snapshot_id: (items, positional, total)
        for snapshot_id, items, positional, total in session.execute(
            select(
                SnapshotItem.snapshot_id,
                func.count(),
                func.count(SnapshotItem.position_id),
                func.coalesce(
                    func.sum(SnapshotItem.value_base).filter(
                        SnapshotItem.in_invest_portfolio.is_(True)
                    ),
                    0,
                ),
            )
            .where(SnapshotItem.snapshot_id.in_(ids))
            .group_by(SnapshotItem.snapshot_id)
        )
    }
    facts: dict[tuple[int, int], SnapshotFact] = {}
    for key, (snapshot_id, date) in last_by_month.items():
        items, positional, total = sums.get(snapshot_id, (0, 0, Decimal(0)))
        if items and positional == items:
            facts[key] = SnapshotFact(Decimal(total), date)
    return facts


def _get_plan(session: Session, year: int) -> Plan | None:
    return session.scalar(select(Plan).where(Plan.year == year))


def _require_plan(session: Session, year: int) -> Plan:
    plan = _get_plan(session, year)
    if plan is None:
        raise NotFound(f"No plan for {year}")
    return plan


def list_plans(session: Session) -> list[PlanRead]:
    return [read_of(p) for p in session.scalars(select(Plan).order_by(Plan.year))]


def get_plan(session: Session, year: int) -> PlanRead:
    return read_of(_require_plan(session, year))


def upsert_params(session: Session, year: int, params: PlanParams) -> Plan:
    """Create the year's plan or replace its parameters, without committing."""
    plan = _get_plan(session, year)
    if plan is None:
        plan = Plan(year=year)
        session.add(plan)
    plan.start_value = params.start_value
    plan.annual_rate = params.annual_rate
    plan.tax_factor = params.tax_factor
    plan.monthly_contribution = params.monthly_contribution
    return plan


def put_plan(session: Session, year: int, params: PlanParams) -> PlanRead:
    """Create the year's plan or replace its parameters; month rows are kept."""
    plan = upsert_params(session, year, params)
    session.commit()
    return read_of(plan)


def delete_plan(session: Session, year: int) -> None:
    session.delete(_require_plan(session, year))
    session.commit()


def put_month(session: Session, year: int, month: int, update: PlanMonthUpdate) -> PlanVsActual:
    """Replace one month's inputs (None clears), then return the recomputed year. Interest
    received is not an input here: it is the sum of the month's interest entries.

    The result is computed before the commit, so a failure rolls the change back instead of
    leaving it half applied; nothing after the commit can raise.
    """
    plan = _require_plan(session, year)
    row = next((m for m in plan.months if m.month == month), None)
    try:
        if update.contribution is None and update.portfolio_fact is None:
            if row is not None:
                plan.months.remove(row)  # delete-orphan: an empty month row is not kept
        else:
            if row is None:
                row = PlanMonth(month=month)
                plan.months.append(row)
            row.contribution = update.contribution
            row.portfolio_fact = update.portfolio_fact
        result = plan_vs_actual(session, year)
    except Exception:
        session.rollback()
        raise
    session.commit()
    return result


def upsert_month_inputs(
    plan: Plan,
    month: int,
    *,
    contribution: Decimal | None,
    portfolio_fact: Decimal | None,
    clear_portfolio_fact: bool = False,
) -> None:
    """Spreadsheet-import upsert, no commit: the contribution override is replaced, while a None
    portfolio value keeps the value already stored (a re-import never clears what was typed in),
    unless `clear_portfolio_fact` asks for the stored portfolio value to be dropped. A month row
    with nothing left in it is removed."""
    row = next((m for m in plan.months if m.month == month), None)
    if row is None:
        if contribution is None and portfolio_fact is None:
            return
        row = PlanMonth(month=month)
        plan.months.append(row)
    row.contribution = contribution
    if clear_portfolio_fact:
        row.portfolio_fact = None
    elif portfolio_fact is not None:
        row.portfolio_fact = portfolio_fact
    if row.contribution is None and row.portfolio_fact is None:
        plan.months.remove(row)  # delete-orphan: never leave an all-null row


def plan_vs_actual(session: Session, year: int) -> PlanVsActual:
    plan = _require_plan(session, year)
    entry_sums = month_interest(session, year)
    stored = {m.month: m for m in plan.months}
    inputs = {
        month: MonthInputs(
            contribution=None if month not in stored else stored[month].contribution,
            interest_fact=entry_sums.get(month),
            portfolio_fact=None if month not in stored else stored[month].portfolio_fact,
        )
        for month in set(stored) | set(entry_sums)
    }
    first, end_exclusive = _month_span(year)
    facts = snapshot_facts_by_month(session, first, end_exclusive)
    snapshot_facts = {month: fact for (y, month), fact in facts.items() if y == year}

    previous_plan = _get_plan(session, year - 1)
    previous_manual = None
    if previous_plan is not None:
        previous_manual = next(
            (m.portfolio_fact for m in previous_plan.months if m.month == 12), None
        )
    previous_december = resolve_fact(previous_manual, facts.get((year - 1, 12)))

    return build_plan_vs_actual(year, _params_of(plan), inputs, snapshot_facts, previous_december)
