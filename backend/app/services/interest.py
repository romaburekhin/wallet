"""Interest received as entries by category.

A month's interest fact is the sum of its entries' `value_base` and is never stored.
`value_base` = amount x rate quantized to 4 places, half up (the amount itself for the base
currency); sums add the rounded values. A foreign entry without a rate is rejected, never read
as 1.
"""

import datetime as dt
from collections import defaultdict
from decimal import ROUND_HALF_UP, Decimal, localcontext

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import Currency, FxRate, IncomeCategory, InterestEntry
from app.schemas.enums import SuggestedRateSource
from app.schemas.interest import (
    IncomeCategoryCreate,
    IncomeCategoryRead,
    InterestEntryRead,
    InterestEntryWrite,
    InterestSummary,
    InterestSummaryRow,
    SuggestedRate,
)
from app.services.errors import Conflict, NotFound, ValidationFailed

MONEY_STEP = Decimal("0.0001")
# Largest magnitude the Money (20, 4) type can carry.
MONEY_LIMIT = Decimal(10) ** 16
_PRECISION = 60  # amount (20 digits) x rate (20 digits) must not lose a digit


def value_base(amount: Decimal, rate: Decimal | None) -> Decimal:
    """The entry's value in the base currency, rounded half up to 4 places."""
    with localcontext() as ctx:
        ctx.prec = _PRECISION
        raw = amount if rate is None else amount * rate
        return raw.quantize(MONEY_STEP, rounding=ROUND_HALF_UP)


# --- categories ------------------------------------------------------------------------------


def list_categories(session: Session) -> list[IncomeCategoryRead]:
    rows = session.execute(
        select(IncomeCategory, func.count(InterestEntry.id))
        .outerjoin(InterestEntry, InterestEntry.category_id == IncomeCategory.id)
        .group_by(IncomeCategory.id)
        .order_by(func.lower(IncomeCategory.name), IncomeCategory.name)
    )
    return [
        IncomeCategoryRead(
            id=category.id,
            name=category.name,
            default_ccy=category.default_ccy,
            entry_count=count,
        )
        for category, count in rows
    ]


def create_category(session: Session, body: IncomeCategoryCreate) -> IncomeCategoryRead:
    if session.get(Currency, body.default_ccy) is None:
        raise ValidationFailed(f"Unknown currency {body.default_ccy}")
    clash = session.scalar(
        select(IncomeCategory.name).where(func.lower(IncomeCategory.name) == body.name.lower())
    )
    if clash is not None:
        raise Conflict(f'A category named "{clash}" already exists')
    category = IncomeCategory(name=body.name, default_ccy=body.default_ccy)
    session.add(category)
    try:
        session.commit()
    except IntegrityError:  # a concurrent create of the same name
        session.rollback()
        raise Conflict(f'A category named "{body.name}" already exists') from None
    return IncomeCategoryRead(
        id=category.id, name=category.name, default_ccy=category.default_ccy, entry_count=0
    )


# --- entries ---------------------------------------------------------------------------------


def _base_currency(session: Session) -> str:
    code = session.scalar(select(Currency.code).where(Currency.is_base.is_(True)))
    if code is None:
        raise ValidationFailed("No base currency is configured")
    return code


def _read(entry: InterestEntry, category_name: str) -> InterestEntryRead:
    return InterestEntryRead(
        id=entry.id,
        date=entry.date,
        category_id=entry.category_id,
        category_name=category_name,
        amount=entry.amount,
        ccy=entry.ccy,
        rate=entry.rate,
        value_base=value_base(entry.amount, entry.rate),
        note=entry.note,
    )


def _validate(session: Session, body: InterestEntryWrite) -> IncomeCategory:
    category = session.get(IncomeCategory, body.category_id)
    if category is None:
        raise ValidationFailed(f"Unknown category {body.category_id}")
    if session.get(Currency, body.ccy) is None:
        raise ValidationFailed(f"Unknown currency {body.ccy}")
    if body.ccy == _base_currency(session):
        if body.rate is not None:
            raise ValidationFailed(f"No rate for the base currency {body.ccy}")
    elif body.rate is None:
        raise ValidationFailed(f"A rate is required for {body.ccy}")
    if abs(value_base(body.amount, body.rate)) >= MONEY_LIMIT:
        raise ValidationFailed("The value is too large to represent")
    return category


def _apply(entry: InterestEntry, body: InterestEntryWrite) -> None:
    entry.date = body.date
    entry.category_id = body.category_id
    entry.amount = body.amount
    entry.ccy = body.ccy
    entry.rate = body.rate
    entry.note = body.note


def list_entries(session: Session, year: int, month: int | None) -> list[InterestEntryRead]:
    first, end = _range(year, month)
    rows = session.execute(
        select(InterestEntry, IncomeCategory.name)
        .join(IncomeCategory, IncomeCategory.id == InterestEntry.category_id)
        .where(InterestEntry.date >= first, InterestEntry.date < end)
        .order_by(InterestEntry.date, InterestEntry.id)
    )
    return [_read(entry, name) for entry, name in rows]


def create_entry(session: Session, body: InterestEntryWrite) -> InterestEntryRead:
    category = _validate(session, body)
    entry = InterestEntry()
    _apply(entry, body)
    session.add(entry)
    session.commit()
    session.refresh(entry)  # the stored precision (4 and 8 places), not the request's
    return _read(entry, category.name)


def update_entry(session: Session, entry_id: int, body: InterestEntryWrite) -> InterestEntryRead:
    entry = session.get(InterestEntry, entry_id)
    if entry is None:
        raise NotFound(f"No interest entry {entry_id}")
    category = _validate(session, body)
    _apply(entry, body)
    session.commit()
    session.refresh(entry)
    return _read(entry, category.name)


def delete_entry(session: Session, entry_id: int) -> None:
    entry = session.get(InterestEntry, entry_id)
    if entry is None:
        raise NotFound(f"No interest entry {entry_id}")
    session.delete(entry)
    session.commit()


def _range(year: int, month: int | None) -> tuple[dt.date, dt.date]:
    """[first day, first day after) of the year, or of one month of it."""
    if month is None:
        return dt.date(year, 1, 1), dt.date(year + 1, 1, 1)
    end = dt.date(year + 1, 1, 1) if month == 12 else dt.date(year, month + 1, 1)
    return dt.date(year, month, 1), end


# --- suggested rate --------------------------------------------------------------------------


def suggested_rate(session: Session, ccy: str, date: dt.date) -> SuggestedRate | None:
    """The bank rate to prefill: the latest entry in `ccy` on or before `date` (by date, then
    id), else the stored FX rate on or before `date`, else the earliest entry after `date`."""
    if ccy == _base_currency(session):
        raise ValidationFailed(f"{ccy} is the base currency: it has no rate")
    entries = select(InterestEntry.rate).where(
        InterestEntry.ccy == ccy, InterestEntry.rate.is_not(None)
    )
    before = session.scalar(
        entries.where(InterestEntry.date <= date)
        .order_by(InterestEntry.date.desc(), InterestEntry.id.desc())
        .limit(1)
    )
    if before is not None:
        return SuggestedRate(rate=before, source=SuggestedRateSource.ENTRY)
    stored = session.scalar(
        select(FxRate.rate_to_base)
        .where(FxRate.ccy == ccy, FxRate.date <= date)
        .order_by(FxRate.date.desc())
        .limit(1)
    )
    if stored is not None:
        return SuggestedRate(rate=stored, source=SuggestedRateSource.FX_RATE)
    after = session.scalar(
        entries.where(InterestEntry.date > date)
        .order_by(InterestEntry.date, InterestEntry.id)
        .limit(1)
    )
    if after is not None:
        return SuggestedRate(rate=after, source=SuggestedRateSource.ENTRY)
    return None


# --- sums ------------------------------------------------------------------------------------


def month_interest(session: Session, year: int) -> dict[int, Decimal]:
    """Month -> sum of the entries' rounded values; months without entries are absent."""
    first, end = _range(year, None)
    rows = session.execute(
        select(InterestEntry.date, InterestEntry.amount, InterestEntry.rate).where(
            InterestEntry.date >= first, InterestEntry.date < end
        )
    )
    sums: dict[int, Decimal] = defaultdict(lambda: Decimal(0).quantize(MONEY_STEP))
    for date, amount, rate in rows:
        sums[date.month] += value_base(amount, rate)
    return dict(sums)


def interest_summary(session: Session, year: int) -> InterestSummary:
    first, end = _range(year, None)
    rows = session.execute(
        select(
            IncomeCategory.id,
            IncomeCategory.name,
            InterestEntry.date,
            InterestEntry.amount,
            InterestEntry.rate,
        )
        .join(IncomeCategory, IncomeCategory.id == InterestEntry.category_id)
        .where(InterestEntry.date >= first, InterestEntry.date < end)
    )
    zero = Decimal(0).quantize(MONEY_STEP)
    names: dict[int, str] = {}
    by_category: dict[int, list[Decimal | None]] = {}
    month_totals: list[Decimal | None] = [None] * 12
    for category_id, name, date, amount, rate in rows:
        value = value_base(amount, rate)
        names[category_id] = name
        months = by_category.setdefault(category_id, [None] * 12)
        index = date.month - 1
        months[index] = (months[index] or zero) + value
        month_totals[index] = (month_totals[index] or zero) + value
    summary_rows = [
        InterestSummaryRow(
            category_id=category_id,
            category_name=names[category_id],
            months=months,
            total=sum((m for m in months if m is not None), zero),
        )
        for category_id, months in by_category.items()
    ]
    summary_rows.sort(key=lambda r: (-r.total, r.category_name))
    return InterestSummary(
        year=year,
        rows=summary_rows,
        month_totals=month_totals,
        total=sum((m for m in month_totals if m is not None), zero),
    )


# --- spreadsheet import ----------------------------------------------------------------------

IMPORTED_CATEGORY = "Imported"


def set_imported_interest(
    session: Session, year: int, month: int, amount: Decimal, note: str | None
) -> tuple[bool, Decimal | None]:
    """Make the month's spreadsheet total one "Imported" entry in the base currency, dated the
    month's last day, replacing the month's earlier Imported entries. No commit.

    A month that has entries in any other category is left alone (adding the spreadsheet's total
    on top of payouts entered in the app would count them twice). Returns `(kept, previous)`:
    `kept` is True when the month was left alone; `previous` is the sum of the Imported entries
    that were there before (None when there were none).
    """
    first, end = _range(year, month)
    rows = list(
        session.execute(
            select(InterestEntry, IncomeCategory.name)
            .join(IncomeCategory, IncomeCategory.id == InterestEntry.category_id)
            .where(InterestEntry.date >= first, InterestEntry.date < end)
        )
    )
    if any(name != IMPORTED_CATEGORY for _, name in rows):
        return True, None
    category_id = session.scalar(
        select(IncomeCategory.id).where(IncomeCategory.name == IMPORTED_CATEGORY)
    )
    if category_id is None:
        raise ValidationFailed(f'The income category "{IMPORTED_CATEGORY}" does not exist')
    previous = (
        sum((value_base(e.amount, e.rate) for e, _ in rows), Decimal(0).quantize(MONEY_STEP))
        if rows
        else None
    )
    for entry, _ in rows:
        session.delete(entry)
    session.add(
        InterestEntry(
            date=end - dt.timedelta(days=1),
            category_id=category_id,
            amount=amount,
            ccy=_base_currency(session),
            rate=None,
            note=note,
        )
    )
    return False, previous
