"""Plan importer tests on a tiny synthetic workbook (made-up numbers only, no real data).

openpyxl cannot write cached formula results, so the cells the importer reads as values (A, C3, D,
F, H, I) are plain numbers; only E and the C chain (rows 4+) are formulas. F is computed with the
service so the importer's cross-check passes.
"""

import datetime as dt
from decimal import Decimal
from pathlib import Path

import openpyxl
import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.importers.excel import ImportFailed
from app.importers.plans import (
    ParsedMonth,
    _interest_note,
    import_plans,
    parse_plans,
    render_summary,
)
from app.models import (
    IncomeCategory,
    InterestEntry,
    Plan,
    PlanMonth,
    Position,
    Snapshot,
    SnapshotItem,
)
from app.schemas.enums import AssetClass, SnapshotSource, SnapshotStatus
from app.schemas.plan import PlanParams
from app.services import plans as svc

D = Decimal
START = 1000000
FACT_MARCH = 123456.78
FACT_APRIL = 234567.89
FACT_NOVEMBER = 345678.9


def _fill(
    sheet,
    year: int,
    rate: str,
    tax: str | None,
    addons: list[int],
    h: dict,
    i: dict,
    interest_formula: str | None = None,
) -> None:
    formula = interest_formula or f"=C3*{rate}%/12" + (f"*{tax}" if tax else "")
    params = PlanParams(
        start_value=D(START),
        annual_rate=D(rate) / 100,
        tax_factor=D(tax or 1),
        monthly_contribution=D(max(set(addons), key=addons.count)),
    )
    overrides = {m + 1: D(a) for m, a in enumerate(addons) if D(a) != params.monthly_contribution}
    path = svc.planned_path(params, overrides)
    for month in range(1, 13):
        row = month + 2
        sheet.cell(row, 1).value = dt.datetime(year, month, 1)
        sheet.cell(row, 3).value = float(START) if month == 1 else f"=F{row - 1}"
        sheet.cell(row, 4).value = float(addons[month - 1])
        sheet.cell(row, 5).value = formula.replace("C3", f"C{row}")
        sheet.cell(row, 6).value = float(path[month - 1].end)
        if month in h:
            sheet.cell(row, 8).value = h[month]
        if month in i:
            sheet.cell(row, 9).value = i[month]


def build_workbook(path: Path, *, interest_formula: str | None = None) -> Path:
    wb = openpyxl.Workbook()
    first = wb.active
    first.title = "Invest portfolio"
    _fill(
        first,
        2026,
        "12",
        None,
        [0] + [50000] * 11,
        {3: 1111.5, 4: 2222.25, 11: 3333.0},
        {3: FACT_MARCH, 4: FACT_APRIL, 11: FACT_NOVEMBER},
        interest_formula,
    )
    second = wb.create_sheet("2027")
    _fill(second, 2027, "12", "0.9", [70000] * 12, {}, {})
    wb.save(path)
    return path


@pytest.fixture
def workbook(tmp_path: Path) -> Path:
    return build_workbook(tmp_path / "plans.xlsx")


def test_parse_reads_year_rate_tax_default_contribution_and_overrides(workbook: Path) -> None:
    plan_2026, plan_2027 = parse_plans(workbook)
    assert plan_2026.year == 2026
    assert plan_2026.params.start_value == D(START)
    assert plan_2026.params.annual_rate == D("0.12")
    assert plan_2026.params.tax_factor == D("1")
    assert plan_2026.params.monthly_contribution == D("50000")
    assert plan_2026.overrides == {1: D("0")}
    assert plan_2027.params.tax_factor == D("0.9")
    assert plan_2027.params.monthly_contribution == D("70000")
    assert plan_2027.overrides == {}
    assert plan_2026.months[2].interest_fact == D("1111.5")
    assert plan_2026.months[2].portfolio_fact == D(str(FACT_MARCH))
    assert plan_2026.months[4].interest_fact is None


@pytest.mark.parametrize("formula", ["=C3*0.12/12", "=C3*12%/12+100", "=C3*12%", "12"])
def test_unexpected_interest_formula_fails_loudly(tmp_path: Path, formula: str) -> None:
    path = build_workbook(tmp_path / "bad.xlsx", interest_formula=formula)
    with pytest.raises(ImportFailed, match="E3"):
        parse_plans(path)


def test_a_row_with_a_different_interest_formula_fails(tmp_path: Path) -> None:
    path = build_workbook(tmp_path / "plans.xlsx")
    wb = openpyxl.load_workbook(path)
    wb["Invest portfolio"]["E7"] = "=C7*10%/12"
    wb.save(path)
    with pytest.raises(ImportFailed, match="E7"):
        parse_plans(path)


def test_a_computed_end_that_disagrees_with_column_f_fails(tmp_path: Path) -> None:
    path = build_workbook(tmp_path / "plans.xlsx")
    wb = openpyxl.load_workbook(path)
    wb["Invest portfolio"]["F9"] = 1.0
    wb.save(path)
    with pytest.raises(ImportFailed, match="F9"):
        parse_plans(path)


def test_missing_sheet_fails(tmp_path: Path) -> None:
    wb = openpyxl.Workbook()
    wb.active.title = "Invest portfolio"
    wb.save(tmp_path / "x.xlsx")
    with pytest.raises(ImportFailed, match="2027"):
        parse_plans(tmp_path / "x.xlsx")


def _snapshot(session: Session, date: dt.date, *, positional: bool, source: SnapshotSource) -> None:
    snapshot = Snapshot(date=date, status=SnapshotStatus.FINAL, source=source)
    session.add(snapshot)
    session.flush()
    position_id = None
    if positional:
        position = Position(
            name="Broker", asset_class=AssetClass.BANK_CASH, ccy="RUB", in_invest_portfolio=True
        )
        session.add(position)
        session.flush()
        position_id = position.id
    session.add(
        SnapshotItem(
            snapshot_id=snapshot.id,
            position_id=position_id,
            asset_class=AssetClass.BANK_CASH,
            ccy="RUB",
            fx_rate=D(1),
            value_ccy=D(10),
            value_base=D(10),
        )
    )
    session.commit()


def _months(session: Session, year: int) -> dict[int, PlanMonth]:
    return {
        m.month: m for m in session.scalars(select(PlanMonth).join(Plan).where(Plan.year == year))
    }


def _entries(session: Session, year: int = 2026) -> list[tuple]:
    """(date, category, amount, ccy, rate, note) of the year's interest entries."""
    rows = session.execute(
        select(
            InterestEntry.date,
            IncomeCategory.name,
            InterestEntry.amount,
            InterestEntry.ccy,
            InterestEntry.rate,
            InterestEntry.note,
        )
        .join(IncomeCategory, IncomeCategory.id == InterestEntry.category_id)
        .where(
            InterestEntry.date >= dt.date(year, 1, 1), InterestEntry.date < dt.date(year + 1, 1, 1)
        )
        .order_by(InterestEntry.date, InterestEntry.id)
    )
    return [tuple(row) for row in rows]


def _add_entry(session: Session, date: dt.date, amount: str, category: str) -> None:
    category_id = session.scalars(
        select(IncomeCategory.id).where(IncomeCategory.name == category)
    ).one()
    session.add(
        InterestEntry(date=date, category_id=category_id, amount=D(amount), ccy="RUB", rate=None)
    )
    session.commit()


def _state(session: Session) -> dict:
    return {
        (y, m): (r.contribution, r.portfolio_fact)
        for y in (2026, 2027)
        for m, r in _months(session, y).items()
    } | {("entries", y): _entries(session, y) for y in (2026, 2027)}


def test_import_creates_plans_overrides_and_facts(session: Session, workbook: Path) -> None:
    result = import_plans(session, workbook)
    plan = session.scalar(select(Plan).where(Plan.year == 2026))
    assert plan is not None
    assert (plan.annual_rate, plan.tax_factor) == (D("0.12"), D("1"))
    months = _months(session, 2026)
    assert months[1].contribution == D("0")  # January's 0 is an override
    assert months[3].contribution is None
    assert months[3].portfolio_fact == D(str(FACT_MARCH))
    assert 2 not in months  # nothing to store: no all-null rows
    assert all((m.contribution, m.portfolio_fact) != (None, None) for m in months.values())
    assert result.years[0].portfolio_facts_imported == [3, 4, 11]
    assert _months(session, 2027) == {}


def test_portfolio_fact_only_for_months_the_app_cannot_compute(
    session: Session, workbook: Path
) -> None:
    _snapshot(session, dt.date(2026, 3, 28), positional=False, source=SnapshotSource.LEGACY_IMPORT)
    # an app snapshot with positions covers November: its fact stays with the snapshots
    _snapshot(session, dt.date(2026, 11, 14), positional=True, source=SnapshotSource.APP)
    result = import_plans(session, workbook)
    months = _months(session, 2026)
    assert months[3].portfolio_fact == D(str(FACT_MARCH))  # legacy week: imported
    assert months[4].portfolio_fact == D(str(FACT_APRIL))  # no snapshot at all: imported
    assert 11 not in months  # app snapshot: not imported, and nothing else to store
    assert (dt.date(2026, 11, 30), "Imported", D("3333")) in [e[:3] for e in _entries(session)]
    assert result.years[0].portfolio_facts_skipped == [11]


def test_import_writes_imported_entry(session: Session, workbook: Path) -> None:
    result = import_plans(session, workbook)
    assert _entries(session) == [
        (dt.date(2026, 3, 31), "Imported", D("1111.5"), "RUB", None, None),
        (dt.date(2026, 4, 30), "Imported", D("2222.25"), "RUB", None, None),
        (dt.date(2026, 11, 30), "Imported", D("3333"), "RUB", None, None),
    ]
    assert result.years[0].interest_facts == 3 and result.years[0].interest_kept == []


def test_the_formula_in_h_becomes_the_note() -> None:
    assert _interest_note("=100+20.5") == "=100+20.5"
    assert _interest_note(300) is None
    assert _interest_note("=") is None
    assert _interest_note(None) is None


def test_import_stores_the_parsed_note(
    session: Session, workbook: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = parse_plans(workbook)
    march = real[0].months[2]
    noted = ParsedMonth(
        march.month, march.addons, march.sheet_end, D("300"), march.portfolio_fact, "=100+200"
    )
    months = [noted if m.month == 3 else m for m in real[0].months]
    patched = [real[0].__class__(**{**real[0].__dict__, "months": months}), real[1]]
    monkeypatch.setattr("app.importers.plans.parse_plans", lambda _path: patched)
    import_plans(session, workbook)
    assert _entries(session)[0] == (
        dt.date(2026, 3, 31),
        "Imported",
        D("300"),
        "RUB",
        None,
        "=100+200",
    )


def test_reimport_replaces_imported_entry(session: Session, workbook: Path) -> None:
    import_plans(session, workbook)
    wb = openpyxl.load_workbook(workbook)
    wb["Invest portfolio"]["H5"] = 310  # March: 1111.5 -> 310
    wb.save(workbook)
    result = import_plans(session, workbook)
    march = [e for e in _entries(session) if e[0].month == 3]
    assert [e[:3] for e in march] == [(dt.date(2026, 3, 31), "Imported", D("310"))]
    assert "2026-03 interest fact: 1111.5000 -> 310.0000" in render_summary(result)


def test_reimport_skips_months_with_app_entries(session: Session, workbook: Path) -> None:
    _add_entry(session, dt.date(2026, 3, 12), "50", "Coupons")
    result = import_plans(session, workbook)
    march = [e[:3] for e in _entries(session) if e[0].month == 3]
    assert march == [(dt.date(2026, 3, 12), "Coupons", D("50"))]  # no Imported entry added
    assert result.years[0].interest_kept == [3]
    assert result.years[0].interest_facts == 2  # April and November
    assert "interest kept (entered in the app): 3" in render_summary(result)
    # The sum the app shows for March is unchanged by a second import.
    import_plans(session, workbook)
    assert [e[:3] for e in _entries(session) if e[0].month == 3] == march


def test_reimport_after_an_app_entry_keeps_the_old_imported_entry(
    session: Session, workbook: Path
) -> None:
    import_plans(session, workbook)  # March gets an Imported entry
    _add_entry(session, dt.date(2026, 3, 12), "50", "Coupons")
    wb = openpyxl.load_workbook(workbook)
    wb["Invest portfolio"]["H5"] = 999
    wb.save(workbook)
    result = import_plans(session, workbook)
    march = [e[:3] for e in _entries(session) if e[0].month == 3]
    assert march == [
        (dt.date(2026, 3, 12), "Coupons", D("50")),
        (dt.date(2026, 3, 31), "Imported", D("1111.5")),
    ]
    assert result.years[0].interest_kept == [3]


def test_parse_reads_the_h_formula_as_the_note(tmp_path: Path) -> None:
    path = build_workbook(tmp_path / "plans.xlsx")
    wb = openpyxl.load_workbook(path)
    wb["Invest portfolio"]["H5"] = "=100+20.5"  # no cached value: the fact stays None
    wb.save(path)
    march = parse_plans(path)[0].months[2]
    assert march.interest_note == "=100+20.5" and march.interest_fact is None


def test_a_too_long_formula_is_imported_without_a_note(
    session: Session, workbook: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = parse_plans(workbook)
    march = real[0].months[2]
    long_note = "=" + "1+" * 300 + "1"
    long_month = ParsedMonth(
        march.month, march.addons, march.sheet_end, D("300"), march.portfolio_fact, long_note
    )
    months = [long_month if m.month == 3 else m for m in real[0].months]
    patched = [real[0].__class__(**{**real[0].__dict__, "months": months}), real[1]]
    monkeypatch.setattr("app.importers.plans.parse_plans", lambda _path: patched)
    result = import_plans(session, workbook)
    assert _entries(session)[0] == (dt.date(2026, 3, 31), "Imported", D("300"), "RUB", None, None)
    assert result.years[0].interest_notes_dropped == [3]
    assert "too long for a note" in render_summary(result)


def test_empty_h_keeps_entries(session: Session, workbook: Path) -> None:
    import_plans(session, workbook)
    wb = openpyxl.load_workbook(workbook)
    wb["Invest portfolio"]["H5"] = None  # March has no fact in the sheet any more
    wb.save(workbook)
    import_plans(session, workbook)
    assert (dt.date(2026, 3, 31), "Imported", D("1111.5")) in [e[:3] for e in _entries(session)]


def test_zero_h_imports_zero(session: Session, workbook: Path) -> None:
    wb = openpyxl.load_workbook(workbook)
    wb["Invest portfolio"]["H5"] = 0
    wb.save(workbook)
    import_plans(session, workbook)
    march = [e for e in _entries(session) if e[0].month == 3]
    assert [e[2] for e in march] == [D("0")]


def test_import_is_idempotent(session: Session, workbook: Path) -> None:
    import_plans(session, workbook)
    first = _state(session)
    import_plans(session, workbook)
    assert _state(session) == first
    assert session.scalar(select(func.count()).select_from(Plan)) == 2


def test_import_replaces_parameters_and_never_clears_typed_facts(
    session: Session, workbook: Path
) -> None:
    import_plans(session, workbook)
    plan = session.scalar(select(Plan).where(Plan.year == 2026))
    plan.annual_rate = D("0.5")
    svc.upsert_month_inputs(plan, 5, contribution=None, portfolio_fact=D("123"))
    session.commit()
    _add_entry(session, dt.date(2026, 5, 9), "77", "Coupons")  # the sheet has no H5
    import_plans(session, workbook)
    session.expire_all()
    plan = session.scalar(select(Plan).where(Plan.year == 2026))
    assert plan.annual_rate == D("0.12")
    assert _months(session, 2026)[5].portfolio_fact == D("123")
    assert (dt.date(2026, 5, 9), "Coupons", D("77")) in [e[:3] for e in _entries(session)]


def test_reimport_clears_an_imported_value_a_snapshot_now_supersedes(
    session: Session, workbook: Path
) -> None:
    import_plans(session, workbook)
    assert _months(session, 2026)[11].portfolio_fact == D(str(FACT_NOVEMBER))
    _snapshot(session, dt.date(2026, 11, 14), positional=True, source=SnapshotSource.APP)
    result = import_plans(session, workbook)
    session.expire_all()
    assert 11 not in _months(session, 2026)  # the row held only the imported portfolio value
    assert (dt.date(2026, 11, 30), "Imported", D("3333")) in [e[:3] for e in _entries(session)]
    assert result.years[0].portfolio_facts_cleared == [11]
    assert result.years[0].portfolio_facts_shadowing == []


def test_reimport_keeps_a_different_manual_value_and_reports_the_shadowing(
    session: Session, workbook: Path
) -> None:
    import_plans(session, workbook)
    _months(session, 2026)[11].portfolio_fact = D("42")  # typed in by hand
    session.commit()
    _snapshot(session, dt.date(2026, 11, 14), positional=True, source=SnapshotSource.APP)
    result = import_plans(session, workbook)
    session.expire_all()
    assert _months(session, 2026)[11].portfolio_fact == D("42")
    assert result.years[0].portfolio_facts_shadowing == [11]
    assert "month 11: manual value kept, shadows snapshot" in render_summary(result)


def test_a_cleared_value_leaves_no_all_null_row(session: Session, workbook: Path) -> None:
    import_plans(session, workbook)
    wb = openpyxl.load_workbook(workbook)
    wb["Invest portfolio"]["H13"] = None  # November: no interest fact in the sheet any more
    wb.save(workbook)
    _snapshot(session, dt.date(2026, 11, 14), positional=True, source=SnapshotSource.APP)
    import_plans(session, workbook)
    session.expire_all()
    assert 11 not in _months(session, 2026)


def test_dry_run_writes_nothing_and_lists_what_would_change(
    session: Session, workbook: Path
) -> None:
    import_plans(session, workbook)
    plan = session.scalar(select(Plan).where(Plan.year == 2026))
    plan.annual_rate = D("0.5")
    march = session.scalars(
        select(InterestEntry).where(
            InterestEntry.date.between(dt.date(2026, 3, 1), dt.date(2026, 3, 31))
        )
    ).one()
    march.amount = D("7")
    session.commit()

    result = import_plans(session, workbook, dry_run=True)
    summary = render_summary(result)
    assert result.dry_run and "Dry run" in summary
    assert "overwrites the plan parameters and contribution overrides" in summary
    assert "2026 annual_rate: 0.5 -> 0.12" in summary
    assert "2026-03 interest fact: 7.0000 -> 1111.5000" in summary
    session.expire_all()
    assert session.scalar(select(Plan).where(Plan.year == 2026)).annual_rate == D("0.5")
    assert [e[2] for e in _entries(session) if e[0].month == 3] == [D("7")]


def test_dry_run_on_an_empty_database_writes_nothing(session: Session, workbook: Path) -> None:
    result = import_plans(session, workbook, dry_run=True)
    assert session.scalar(select(func.count()).select_from(Plan)) == 0
    assert session.scalar(select(func.count()).select_from(PlanMonth)) == 0
    assert "2026" in render_summary(result) and "2027" in render_summary(result)
