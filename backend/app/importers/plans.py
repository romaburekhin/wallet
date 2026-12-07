"""Import the yearly plans (`Invest portfolio` = 2026, `2027`) from the legacy Wallet Excel.

Both sheets have one row per month in rows 3-14: A date, C portfolio start (C3 is the plan's start
value), D addons, E interest (a formula such as `=C3*15%/12[*0.85]`, parsed for the rate and the
tax factor), F end, H interest fact, I actual portfolio end.

`parse_plans` only reads the file; `import_plans` upserts into the database (idempotent).

A re-import OVERWRITES the plan parameters and the contribution overrides with the sheet's
values (the summary lists the stored values that change). Column H becomes one "Imported"
interest entry per month, replacing the month's earlier Imported entry; a month that has entries
in another category (payouts entered in the app) is kept as it is and reported. Portfolio values
are imported only for months the app cannot compute from its own snapshots.
"""

import datetime as dt
import re
import warnings
from collections import Counter
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Any

import openpyxl
from openpyxl.worksheet.worksheet import Worksheet
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.importers.excel import ImportFailed
from app.models import Plan
from app.schemas.plan import PlanParams
from app.services import interest as interest_service
from app.services import plans as plan_service
from app.services.errors import ValidationFailed

PLAN_SHEETS = ("Invest portfolio", "2027")
FIRST_ROW = 3
LAST_ROW = 14
MONEY_STEP = Decimal("0.0001")
MAX_NOTE_LENGTH = 500  # InterestEntryWrite.note
END_TOLERANCE = Decimal("0.01")
# `=C3*15%/12` or `=C3*15%/12*0.85`; the row number is substituted per row.
INTEREST_RE = re.compile(r"^=C(\d+)\*(\d+(?:\.\d+)?)%/12(?:\*(\d+(?:\.\d+)?))?$")


@dataclass(frozen=True)
class ParsedMonth:
    month: int
    addons: Decimal
    sheet_end: Decimal
    """Column F (planned end), used only to cross-check the computed path."""
    interest_fact: Decimal | None
    portfolio_fact: Decimal | None
    interest_note: str | None = None
    """The formula H was typed as (`=100+20.5`), when it is one."""


@dataclass(frozen=True)
class ParsedPlan:
    sheet: str
    year: int
    params: PlanParams
    months: list[ParsedMonth]
    overrides: dict[int, Decimal]
    """Months whose addons differ from `params.monthly_contribution`."""


@dataclass
class YearSummary:
    year: int
    params: PlanParams
    overrides: dict[int, Decimal]
    interest_facts: int = 0
    interest_notes_dropped: list[int] = field(default_factory=list)
    """Months whose H formula is longer than an entry note may be: stored without the note."""
    interest_kept: list[int] = field(default_factory=list)
    """Months with a sheet value that were left alone: they have entries entered in the app."""
    portfolio_facts_imported: list[int] = field(default_factory=list)
    portfolio_facts_skipped: list[int] = field(default_factory=list)
    """Months with a sheet value that the app computes from its own snapshots."""
    portfolio_facts_cleared: list[int] = field(default_factory=list)
    """Months where an earlier import is superseded by a snapshot: the stored value was removed."""
    portfolio_facts_shadowing: list[int] = field(default_factory=list)
    """Months where a stored value that differs from the sheet is kept and hides the snapshot."""
    changes: list[str] = field(default_factory=list)
    """Stored values (parameters, overrides, imported interest) the sheet overwrites."""


@dataclass
class PlansImportResult:
    years: list[YearSummary]
    dry_run: bool


def _money(value: Any, where: str) -> Decimal:
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise ImportFailed(f"{where}: expected a number, got {value!r}")
    return Decimal(repr(value)).quantize(MONEY_STEP, rounding=ROUND_HALF_UP)


def _optional_money(value: Any, where: str) -> Decimal | None:
    return None if value is None else _money(value, where)


def _interest_note(cell_value: Any) -> str | None:
    """The formula in column H, or None when H holds a plain number."""
    if isinstance(cell_value, str) and cell_value.startswith("=") and len(cell_value) > 1:
        return cell_value
    return None


def _parse_sheet(formulas: Worksheet, values: Worksheet) -> ParsedPlan:
    name = formulas.title

    def where(column: str, row: int) -> str:
        return f"{name}!{column}{row}"

    first_date = values.cell(FIRST_ROW, 1).value
    if not isinstance(first_date, dt.datetime):
        raise ImportFailed(f"{where('A', FIRST_ROW)}: expected a date, got {first_date!r}")
    year = first_date.year

    # The rate and the tax factor come from E3; every other row must have the same shape.
    interest_formula = formulas.cell(FIRST_ROW, 5).value
    match = INTEREST_RE.match(str(interest_formula))
    if match is None or int(match.group(1)) != FIRST_ROW:
        raise ImportFailed(
            f"{where('E', FIRST_ROW)}: unexpected interest formula {interest_formula!r} "
            "(expected =C3*<rate>%/12[*<tax factor>])"
        )
    annual_rate = Decimal(match.group(2)) / 100
    tax_factor = Decimal(match.group(3)) if match.group(3) else Decimal(1)

    addons: dict[int, Decimal] = {}
    parsed: list[ParsedMonth] = []
    for row in range(FIRST_ROW, LAST_ROW + 1):
        month = row - FIRST_ROW + 1
        date = values.cell(row, 1).value
        if not isinstance(date, dt.datetime) or (date.year, date.month) != (year, month):
            raise ImportFailed(f"{where('A', row)}: expected {year}-{month:02d}, got {date!r}")
        formula = str(formulas.cell(row, 5).value)
        expected = interest_formula.replace("C3", f"C{row}")
        if formula != expected:
            raise ImportFailed(f"{where('E', row)}: formula {formula!r} differs from {expected!r}")
        if row > FIRST_ROW and formulas.cell(row, 3).value != f"=F{row - 1}":
            raise ImportFailed(f"{where('C', row)}: start is not the previous end (=F{row - 1})")

        addons[month] = _money(values.cell(row, 4).value, where("D", row))
        parsed.append(
            ParsedMonth(
                month=month,
                addons=addons[month],
                sheet_end=_money(values.cell(row, 6).value, where("F", row)),
                interest_fact=_optional_money(values.cell(row, 8).value, where("H", row)),
                portfolio_fact=_optional_money(values.cell(row, 9).value, where("I", row)),
                interest_note=_interest_note(formulas.cell(row, 8).value),
            )
        )

    # Most common addons value is the default; ties go to the larger value (deterministic).
    counts = Counter(addons.values())
    monthly = max(counts, key=lambda value: (counts[value], value))
    overrides = {month: value for month, value in addons.items() if value != monthly}
    params = PlanParams(
        start_value=_money(values.cell(FIRST_ROW, 3).value, where("C", FIRST_ROW)),
        annual_rate=annual_rate,
        tax_factor=tax_factor,
        monthly_contribution=monthly,
    )
    # The path computed from the parsed parameters must reproduce the sheet's own column F.
    for planned, month in zip(plan_service.planned_path(params, overrides), parsed, strict=True):
        if abs(plan_service.money(planned.end) - month.sheet_end) > END_TOLERANCE:
            raise ImportFailed(
                f"{where('F', month.month + FIRST_ROW - 1)}: the sheet says {month.sheet_end}, "
                f"the parsed plan gives {plan_service.money(planned.end)}"
            )
    return ParsedPlan(name, year, params, parsed, overrides)


def parse_plans(path: Path) -> list[ParsedPlan]:
    """Read the plan sheets (no database). Fails loudly on anything unexpected."""
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        formulas = openpyxl.load_workbook(path)
        values = openpyxl.load_workbook(path, data_only=True)
    missing = [name for name in PLAN_SHEETS if name not in formulas.sheetnames]
    if missing:
        raise ImportFailed(f"Sheet(s) not found: {', '.join(missing)}")
    plans = [_parse_sheet(formulas[name], values[name]) for name in PLAN_SHEETS]
    years = [p.year for p in plans]
    if len(set(years)) != len(years):
        raise ImportFailed(f"Plan sheets resolve to the same year: {years}")
    return plans


def import_plans(session: Session, path: Path, *, dry_run: bool = False) -> PlansImportResult:
    """Upsert both plans. Idempotent.

    Plan parameters and contribution overrides are overwritten with the sheet's values. Interest
    (column H) becomes one Imported entry for the month; an empty H changes nothing, and a month
    that has entries in a category other than Imported is skipped (`interest_kept`).
    `portfolio_fact` (column I) is imported only for months the app cannot compute itself:
    the last final snapshot of the month is a per-class legacy week, or there is none.
    When the app can compute the month, a stored portfolio value equal to the sheet's was imported
    earlier and is now superseded, so it is cleared; a different one is kept (it was typed in) and
    reported. A value the sheet does not provide never clears what is already stored.
    """
    parsed_plans = parse_plans(path)
    summaries: list[YearSummary] = []
    for parsed in parsed_plans:
        existing = session.scalar(select(Plan).where(Plan.year == parsed.year))
        summary = YearSummary(parsed.year, parsed.params, parsed.overrides)
        if existing is not None:
            for name in ("start_value", "annual_rate", "tax_factor", "monthly_contribution"):
                old, new = getattr(existing, name), getattr(parsed.params, name)
                if old != new:
                    summary.changes.append(f"{parsed.year} {name}: {old} -> {new}")
        plan = plan_service.upsert_params(session, parsed.year, parsed.params)
        facts = plan_service.snapshot_facts_by_month(
            session, dt.date(parsed.year, 1, 1), dt.date(parsed.year + 1, 1, 1)
        )
        stored = {row.month: row for row in plan.months}
        for month in parsed.months:
            row = stored.get(month.month)
            override = parsed.overrides.get(month.month)
            if row is not None and row.contribution != override:
                old = "default" if row.contribution is None else row.contribution
                new = "default" if override is None else override
                summary.changes.append(
                    f"{parsed.year}-{month.month:02d} contribution: {old} -> {new}"
                )
            portfolio_fact = None
            clear = False
            if month.portfolio_fact is not None:
                if (parsed.year, month.month) not in facts:
                    portfolio_fact = month.portfolio_fact
                    summary.portfolio_facts_imported.append(month.month)
                else:
                    summary.portfolio_facts_skipped.append(month.month)
                    if row is not None and row.portfolio_fact is not None:
                        if row.portfolio_fact == month.portfolio_fact:
                            clear = True
                            summary.portfolio_facts_cleared.append(month.month)
                        else:
                            summary.portfolio_facts_shadowing.append(month.month)
            if month.interest_fact is not None:
                note = month.interest_note
                if note is not None and len(note) > MAX_NOTE_LENGTH:
                    note = None  # a cut formula would be wrong; the entry write schema caps it
                    summary.interest_notes_dropped.append(month.month)
                try:
                    kept, previous = interest_service.set_imported_interest(
                        session, parsed.year, month.month, month.interest_fact, note
                    )
                except ValidationFailed as error:
                    raise ImportFailed(str(error)) from error
                if kept:
                    summary.interest_kept.append(month.month)
                else:
                    summary.interest_facts += 1
                    if previous not in (None, month.interest_fact):
                        summary.changes.append(
                            f"{parsed.year}-{month.month:02d} interest fact: "
                            f"{previous} -> {month.interest_fact}"
                        )
            plan_service.upsert_month_inputs(
                plan,
                month.month,
                contribution=override,
                portfolio_fact=portfolio_fact,
                clear_portfolio_fact=clear,
            )
        summaries.append(summary)

    if dry_run:
        session.rollback()
    else:
        session.commit()
    return PlansImportResult(summaries, dry_run)


def render_summary(result: PlansImportResult) -> str:
    lines = [
        "Dry run, nothing written." if result.dry_run else "Plans imported.",
        "A re-import overwrites the plan parameters and contribution overrides with the sheet's "
        "values, and replaces each month's Imported interest entry.",
    ]
    for s in result.years:
        lines.append(
            f"{s.year}: start {s.params.start_value}, rate {s.params.annual_rate}, "
            f"tax factor {s.params.tax_factor}, monthly {s.params.monthly_contribution}"
        )
        overrides = ", ".join(f"{m}={v}" for m, v in sorted(s.overrides.items())) or "none"
        imported = ", ".join(map(str, s.portfolio_facts_imported)) or "none"
        skipped = ", ".join(map(str, s.portfolio_facts_skipped)) or "none"
        lines.append(
            f"  overrides: {overrides}; interest facts: {s.interest_facts}; "
            f"portfolio facts imported for months: {imported}; "
            f"left to the snapshots (months): {skipped}"
        )
        if s.interest_kept:
            kept = ", ".join(map(str, s.interest_kept))
            lines.append(f"  interest kept (entered in the app): {kept}")
        if s.interest_notes_dropped:
            dropped = ", ".join(map(str, s.interest_notes_dropped))
            lines.append(f"  interest formula too long for a note, imported without it: {dropped}")
        if s.portfolio_facts_cleared:
            cleared = ", ".join(map(str, s.portfolio_facts_cleared))
            lines.append(f"  superseded by snapshots, stored portfolio value cleared: {cleared}")
        for month in s.portfolio_facts_shadowing:
            lines.append(f"  month {month}: manual value kept, shadows snapshot")
        lines.extend(f"  would change: {change}" for change in s.changes)
    return "\n".join(lines)
