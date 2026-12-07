"""Unit tests for issue detection (pure functions, no database)."""

from dataclasses import dataclass
from decimal import Decimal

from app.schemas.enums import AssetClass, SnapshotIssueCode
from app.schemas.snapshot import SnapshotIssue
from app.services.issues import IssueItem, IssuePosition, _format_base, compute_issues

BANK = AssetClass.BANK_CASH
LIAB = AssetClass.LIABILITY


@dataclass
class P:
    id: int
    name: str
    is_active: bool = True


def item(position_id: int | None, value: str, asset_class: AssetClass = BANK) -> IssueItem:
    return IssueItem(position_id=position_id, asset_class=asset_class, value_base=Decimal(value))


def run(
    items: list[IssueItem],
    previous: list[IssueItem] | None = None,
    positions: list[P] | None = None,
    is_draft: bool = False,
    reopened: bool = False,
) -> list[SnapshotIssue]:
    all_positions = positions or [
        P(i.position_id, f"Pos {i.position_id}") for i in items if i.position_id
    ]
    return compute_issues(
        items=items,
        previous_items=previous,
        positions={p.id: IssuePosition(p.name, p.is_active) for p in all_positions},
        is_draft=is_draft,
        is_checkin_draft=is_draft and not reopened,
    )


def codes(issues: list[SnapshotIssue]) -> list[tuple[SnapshotIssueCode, int | None]]:
    return [(i.code, i.position_id) for i in issues]


def test_negative_balance_flagged_for_non_liability() -> None:
    issues = run([item(1, "-100")])
    assert codes(issues) == [(SnapshotIssueCode.NEGATIVE_BALANCE, 1)]
    assert issues[0].message == "Pos 1 has a negative balance (-\u20bd100)."


def test_liability_is_negative_by_nature() -> None:
    assert run([item(1, "-100", LIAB)]) == []


def test_legacy_items_without_position_are_not_flagged() -> None:
    assert run([item(None, "-100")]) == []


def test_large_change_needs_both_percent_and_absolute_threshold() -> None:
    previous = [item(1, "100000"), item(2, "10000"), item(3, "1000000")]
    current = [
        item(1, "120000"),  # +20% and +20,000: flagged
        item(2, "19999"),  # +99.99% but only 9,999: not flagged
        item(3, "1100000"),  # +100,000 but only 10%: not flagged
    ]
    assert codes(run(current, previous)) == [(SnapshotIssueCode.LARGE_CHANGE, 1)]


def test_large_change_boundary_is_inclusive() -> None:
    previous = [item(1, "50000")]
    assert codes(run([item(1, "60000")], previous)) == [(SnapshotIssueCode.LARGE_CHANGE, 1)]
    assert run([item(1, "59999.99")], previous) == []


def test_large_change_works_for_drops_and_liabilities() -> None:
    previous = [item(1, "100000"), item(2, "-100000", LIAB)]
    current = [item(1, "50000"), item(2, "-200000", LIAB)]
    assert codes(run(current, previous)) == [
        (SnapshotIssueCode.LARGE_CHANGE, 1),
        (SnapshotIssueCode.LARGE_CHANGE, 2),
    ]


def test_position_absent_last_time_is_not_a_large_change() -> None:
    assert run([item(1, "5000000")], [item(2, "1")]) == []


def test_zero_previous_value_uses_the_absolute_threshold_only() -> None:
    previous = [item(1, "0"), item(2, "0")]
    current = [item(1, "10000"), item(2, "9999.99")]
    assert codes(run(current, previous)) == [(SnapshotIssueCode.LARGE_CHANGE, 1)]


def test_no_previous_snapshot_or_legacy_previous_means_no_large_change() -> None:
    assert run([item(1, "5000000")], None) == []
    legacy_previous = [item(None, "1"), item(None, "2", AssetClass.CASH)]
    assert run([item(1, "5000000")], legacy_previous) == []


def test_missing_position_only_for_drafts_and_only_active() -> None:
    positions = [P(1, "A"), P(2, "B"), P(3, "Old", is_active=False)]
    items = [item(1, "5")]
    assert codes(run(items, positions=positions, is_draft=True)) == [
        (SnapshotIssueCode.MISSING_POSITION, 2)
    ]
    assert run(items, positions=positions, is_draft=False) == []


def test_missing_position_not_reported_on_a_reopened_draft() -> None:
    positions = [P(1, "A"), P(2, "B")]
    assert run([item(1, "5")], positions=positions, is_draft=True, reopened=True) == []


def test_archived_position_only_on_drafts() -> None:
    assert run([item(1, "5")], positions=[P(1, "Closed", is_active=False)]) == []


def test_archived_position_flagged() -> None:
    issues = run([item(1, "5")], positions=[P(1, "Closed", is_active=False)], is_draft=True)
    assert codes(issues) == [(SnapshotIssueCode.ARCHIVED_POSITION, 1)]
    assert "Closed" in issues[0].message


def test_issues_are_ordered_by_code_then_position() -> None:
    previous = [item(2, "100000")]
    current = [item(2, "-100000"), item(1, "-5")]
    positions = [P(1, "A"), P(2, "B", is_active=False), P(3, "C")]
    result = codes(run(current, previous, positions, is_draft=True))
    assert result == [
        (SnapshotIssueCode.NEGATIVE_BALANCE, 1),
        (SnapshotIssueCode.NEGATIVE_BALANCE, 2),
        (SnapshotIssueCode.LARGE_CHANGE, 2),
        (SnapshotIssueCode.MISSING_POSITION, 3),
        (SnapshotIssueCode.ARCHIVED_POSITION, 2),
    ]


def test_large_change_message_formats_money_like_the_ui() -> None:
    issues = run([item(1, "50000")], [item(1, "0")])
    assert issues[0].message == (
        "Pos 1 changed by +\u20bd50,000 since the previous snapshot (\u20bd0 to \u20bd50,000)."
    )
    drop = run([item(1, "-2000", LIAB)], [item(1, "18000.5", LIAB)])
    assert drop[0].message == (
        "Pos 1 changed by -\u20bd20,001 since the previous snapshot (\u20bd18,001 to -\u20bd2,000)."
    )


def test_negative_balance_message_has_separators_and_no_decimals() -> None:
    issues = run([item(1, "-1234.5600")])
    assert issues[0].message == "Pos 1 has a negative balance (-\u20bd1,235)."


def test_format_base_basics() -> None:
    assert _format_base(Decimal("0")) == "\u20bd0"
    assert _format_base(Decimal("1234567.5")) == "\u20bd1,234,568"
    assert _format_base(Decimal("-1234.56")) == "-\u20bd1,235"
    assert _format_base(Decimal("999.5")) == "\u20bd1,000"
    assert _format_base(Decimal("999.4999")) == "\u20bd999"


def test_format_base_never_uses_scientific_notation() -> None:
    assert _format_base(Decimal("1E+5")) == "₽100,000"
    assert _format_base(Decimal("-1E+5"), signed=True) == "-₽100,000"


def test_format_base_rounds_half_up() -> None:
    assert _format_base(Decimal("0.5")) == "\u20bd1"
    assert _format_base(Decimal("-0.5")) == "-\u20bd1"
    assert _format_base(Decimal("0.49")) == "\u20bd0"
    assert _format_base(Decimal("2.5")) == "\u20bd3"
    assert _format_base(Decimal("-0.4")) == "\u20bd0"
    assert _format_base(Decimal("-0.0000")) == "\u20bd0"


def test_format_base_signed_delta() -> None:
    assert _format_base(Decimal("50000"), signed=True) == "+\u20bd50,000"
    assert _format_base(Decimal("-50000"), signed=True) == "-\u20bd50,000"
    assert _format_base(Decimal("0"), signed=True) == "\u20bd0"
    assert _format_base(Decimal("0.4"), signed=True) == "\u20bd0"
    assert _format_base(Decimal("0.5"), signed=True) == "+\u20bd1"
    assert _format_base(Decimal("-0.4"), signed=True) == "\u20bd0"
