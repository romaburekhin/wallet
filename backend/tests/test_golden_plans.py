"""Golden test: the plan service must reproduce the spreadsheet's plan sheets.

Reads the real Excel (git-ignored) from WALLET_EXCEL_PATH. Skipped when the file is absent,
unless WALLET_REQUIRE_GOLDEN=1 (then a missing file is a failure). The sheets are read here with
independent openpyxl code (cached values), not through the importer.
"""

import os
import warnings
from decimal import Decimal
from pathlib import Path

import openpyxl
import pytest
from sqlalchemy.orm import Session

from app.importers.excel import import_workbook
from app.importers.plans import import_plans
from app.schemas.plan import PlanVsActual
from app.services import plans as svc

DEFAULT_EXCEL = str(Path(__file__).resolve().parents[2] / "data" / "Wallet.xlsx")
EXCEL_PATH = Path(os.environ.get("WALLET_EXCEL_PATH", DEFAULT_EXCEL))
REQUIRE_GOLDEN = os.environ.get("WALLET_REQUIRE_GOLDEN") == "1"

if not EXCEL_PATH.is_file() and REQUIRE_GOLDEN:
    pytest.fail(f"WALLET_REQUIRE_GOLDEN=1 but the Excel is missing at {EXCEL_PATH}")

pytestmark = pytest.mark.skipif(
    not EXCEL_PATH.is_file(),
    reason=f"Real Excel not found at {EXCEL_PATH}; set WALLET_EXCEL_PATH to run the golden test",
)

SHEETS = {2026: "Invest portfolio", 2027: "2027"}
TOLERANCE = Decimal("0.01")  # the sheet's cached values carry ~10 significant digits


def _dec(value: object) -> Decimal:
    assert isinstance(value, int | float), f"expected a number, got {value!r}"
    return Decimal(repr(value))


@pytest.fixture(scope="module")
def sheets() -> dict[int, openpyxl.worksheet.worksheet.Worksheet]:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        workbook = openpyxl.load_workbook(EXCEL_PATH, data_only=True)
    return {year: workbook[name] for year, name in SHEETS.items()}


@pytest.fixture
def computed(session: Session) -> dict[int, PlanVsActual]:
    import_workbook(session, EXCEL_PATH)  # the snapshots decide which monthly values are imported
    import_plans(session, EXCEL_PATH)
    return {year: svc.plan_vs_actual(session, year) for year in SHEETS}


@pytest.mark.parametrize("year", SHEETS)
def test_planned_path_matches_the_sheet(computed, sheets, year: int) -> None:
    result, sheet = computed[year], sheets[year]
    assert len(result.months) == 12
    for row in result.months:
        sheet_row = row.month + 2
        assert sheet.cell(sheet_row, 1).value.month == row.month
        interest, end = _dec(sheet.cell(sheet_row, 5).value), _dec(sheet.cell(sheet_row, 6).value)
        assert abs(row.plan_interest - interest) <= TOLERANCE, f"{year}-{row.month} interest"
        assert abs(row.plan_end - end) <= TOLERANCE, f"{year}-{row.month} end"
    sheet_total = _dec(sheet.cell(15, 5).value)
    assert abs(result.total_plan_interest - sheet_total) <= TOLERANCE


@pytest.mark.parametrize("year", SHEETS)
def test_interest_difference_matches_column_k(computed, sheets, year: int) -> None:
    result, sheet = computed[year], sheets[year]
    checked = 0
    for row in result.months:
        k = sheet.cell(row.month + 2, 11).value
        if not isinstance(k, int | float):
            continue
        assert row.interest_diff is not None, f"{year}-{row.month}"
        assert abs(row.interest_diff - _dec(k)) <= TOLERANCE, f"{year}-{row.month} diff"
        checked += 1
    assert checked == (8 if year == 2026 else 0)  # Mar-Oct 2026 have a difference in the sheet


def test_2026_portfolio_facts_come_from_the_import_for_mar_to_oct_only(computed) -> None:
    months = {row.month: row for row in computed[2026].months}
    for month in range(3, 11):
        assert months[month].portfolio_fact_source == "manual", month
        assert months[month].portfolio_fact is not None
    # November has app snapshots with positions: the value is computed, not imported
    assert months[11].portfolio_fact_source == "snapshot"
    assert months[1].portfolio_fact is None and months[2].portfolio_fact is None
    assert computed[2026].latest_fact_month == 11
    assert all(row.portfolio_fact is None for row in computed[2027].months)
