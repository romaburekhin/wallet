"""Golden test: the imported snapshots must reconcile with the Excel `model` sheet.

Reads the real Excel (git-ignored) from WALLET_EXCEL_PATH. Skipped when the file is absent,
unless WALLET_REQUIRE_GOLDEN=1 (then a missing file is a failure).
Excel is read independently of the importer (own openpyxl code) so the check is not circular.
"""

import datetime as dt
import os
import warnings
from collections import Counter
from decimal import Decimal
from pathlib import Path

import openpyxl
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.importers.excel import import_workbook
from app.models import Snapshot
from app.schemas.enums import AssetClass
from app.services import snapshot_views

DEFAULT_EXCEL = str(Path(__file__).resolve().parents[2] / "data" / "Wallet.xlsx")
EXCEL_PATH = Path(os.environ.get("WALLET_EXCEL_PATH", DEFAULT_EXCEL))
REQUIRE_GOLDEN = os.environ.get("WALLET_REQUIRE_GOLDEN") == "1"

if not EXCEL_PATH.is_file() and REQUIRE_GOLDEN:
    pytest.fail(f"WALLET_REQUIRE_GOLDEN=1 but the Excel is missing at {EXCEL_PATH}")

pytestmark = pytest.mark.skipif(
    not EXCEL_PATH.is_file(),
    reason=f"Real Excel not found at {EXCEL_PATH}; set WALLET_EXCEL_PATH to run the golden test",
)

GOLDEN_DATE = dt.date(2026, 11, 14)
EXCEL_CLASS_ROWS = {  # `model` rows 63-70 (labels checked below)
    63: ("shares", AssetClass.SHARE),
    64: ("bond", AssetClass.BOND),
    65: ("funds", AssetClass.FUND),
    66: ("AR", AssetClass.RECEIVABLE),
    67: ("Bank cash", AssetClass.BANK_CASH),
    68: ("Cash", AssetClass.CASH),
    69: ("Crypto", AssetClass.CRYPTO),
    70: ("Deposit", AssetClass.DEPOSIT),
}
TOTAL_ROW = 71
KOPECK = Decimal("0.01")


def _dec(value: object) -> Decimal:
    assert isinstance(value, int | float), f"expected a number, got {value!r}"
    return Decimal(repr(value))


def _load_model() -> openpyxl.worksheet.worksheet.Worksheet:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        return openpyxl.load_workbook(EXCEL_PATH, data_only=True)["model"]


def _date_columns(model) -> dict[dt.date, int]:
    """Every datetime in row 62, scanning to max_column (independent of the importer's loop)."""
    return {
        model.cell(62, col).value.date(): col
        for col in range(2, model.max_column + 1)
        if isinstance(model.cell(62, col).value, dt.datetime)
    }


def _check_labels(model) -> None:
    for row, (label, _) in EXCEL_CLASS_ROWS.items():
        assert str(model.cell(row, 1).value).lower() == label.lower()
    assert str(model.cell(TOTAL_ROW, 1).value).lower() == "total"


@pytest.fixture(scope="module")
def model():
    sheet = _load_model()
    _check_labels(sheet)
    return sheet


@pytest.fixture
def imported(session: Session, model):
    import_workbook(session, EXCEL_PATH)
    snapshot = session.scalar(select(Snapshot).where(Snapshot.date == GOLDEN_DATE))
    assert snapshot is not None
    return snapshot_views.get_detail(session, snapshot.id)


@pytest.fixture(scope="module")
def excel_golden(model) -> dict:
    column = _date_columns(model)[GOLDEN_DATE]
    per_class = {
        cls: _dec(model.cell(row, column).value) for row, (_, cls) in EXCEL_CLASS_ROWS.items()
    }
    return {"per_class": per_class, "total": _dec(model.cell(TOTAL_ROW, column).value)}


def _app_classes(detail) -> dict[AssetClass, Decimal]:
    return {row.asset_class: row.value_base for row in detail.by_asset_class}


def _tolerance(detail, *classes: AssetClass) -> Decimal:
    """Excel sums unrounded products (crypto even has 4 decimals); the app rounds every item's
    RUB value to the kopeck (half up). Worst case is half a kopeck per item."""
    counts = Counter(item.asset_class for item in detail.items)
    return Decimal("0.005") * sum(counts[c] for c in classes)


@pytest.mark.parametrize(
    "asset_class",
    [
        AssetClass.SHARE,
        AssetClass.BOND,
        AssetClass.FUND,
        AssetClass.CRYPTO,
        AssetClass.DEPOSIT,
        AssetClass.CASH,
        AssetClass.BANK_CASH,
    ],
)
def test_class_total_matches_excel(imported, excel_golden: dict, asset_class: AssetClass) -> None:
    # bank_cash included: negative bank cash balances stay in bank_cash, so it matches Excel.
    app_value = _app_classes(imported)[asset_class]
    diff = app_value - excel_golden["per_class"][asset_class]
    assert abs(diff) <= _tolerance(imported, asset_class), f"{asset_class}: diff {diff}"


def test_ar_is_netted_in_excel_but_split_in_app(imported, excel_golden: dict) -> None:
    # Known difference: Excel AR is one netted number (receivables minus the negative AR rows,
    # e.g. credit card and debts). The app splits receivable and liability, so
    # receivable + liability == Excel AR, while receivable alone is larger.
    classes = _app_classes(imported)
    receivable = classes[AssetClass.RECEIVABLE]
    liability = classes[AssetClass.LIABILITY]
    excel_ar = excel_golden["per_class"][AssetClass.RECEIVABLE]
    assert receivable > excel_ar > 0
    assert liability < 0
    diff = receivable + liability - excel_ar
    assert abs(diff) <= _tolerance(imported, AssetClass.RECEIVABLE, AssetClass.LIABILITY), diff


def test_grand_total_matches_excel_total(imported, excel_golden: dict) -> None:
    # Tolerance 2 kopecks is empirical: only the unrounded Excel crypto/fund products differ
    # (half-kopeck rounding in the app); everything else is exact.
    diff = imported.totals.net_worth_base - excel_golden["total"]
    assert abs(diff) <= Decimal("0.02"), f"net worth diff {diff}"
    assert (
        imported.totals.assets_base + imported.totals.liabilities_base
        == imported.totals.net_worth_base
    )
    assert imported.totals.liabilities_base < 0


def test_breakdowns_add_up_to_net_worth(imported) -> None:
    assert sum(r.value_base for r in imported.by_asset_class) == imported.totals.net_worth_base
    assert sum(r.value_base for r in imported.by_currency) == imported.totals.net_worth_base
    assert sum(i.value_base for i in imported.items) == imported.totals.net_worth_base


def test_legacy_history_matches_excel(session: Session, model) -> None:
    """90 dates (confirmed against the file), one snapshot each, values equal the Excel cells."""
    columns = _date_columns(model)
    assert len(columns) == 90
    import_workbook(session, EXCEL_PATH)
    summaries = {s.date: s for s in snapshot_views.list_summaries(session)}
    assert set(summaries) == set(columns)

    legacy_dates = sorted(d for d in columns if d != GOLDEN_DATE)  # golden date is replaced
    picks = [legacy_dates[0], legacy_dates[len(legacy_dates) // 2], legacy_dates[-1]]
    for date in picks:
        detail = snapshot_views.get_detail(session, summaries[date].id)
        app_classes = _app_classes(detail)
        for row, (_, cls) in EXCEL_CLASS_ROWS.items():
            cell = model.cell(row, columns[date]).value
            if cell is None:
                assert cls not in app_classes, f"{date} {cls}: empty Excel cell must be no item"
                continue
            # Legacy values are rounded to the kopeck (half up): at most half a kopeck off.
            diff = app_classes[cls] - _dec(cell)
            assert abs(diff) <= Decimal("0.005"), f"{date} {cls}: diff {diff}"
        assert all(item.position_id is None for item in detail.items)

    # Net worth vs the Excel Total row for every legacy date. The tolerance is empirical: up to
    # 8 classes x half a kopeck of rounding, plus Excel's own rounding of Total.
    for date in legacy_dates:
        total = _dec(model.cell(TOTAL_ROW, columns[date]).value)
        diff = summaries[date].totals.net_worth_base - total
        assert abs(diff) <= Decimal("0.05"), f"{date}: diff {diff}"
