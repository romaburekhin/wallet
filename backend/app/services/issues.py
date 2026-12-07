"""Check-in issues: warnings computed on read, never stored and never blocking."""

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal

from app.schemas.enums import AssetClass, SnapshotIssueCode
from app.schemas.snapshot import SnapshotIssue

LARGE_CHANGE_RATIO = Decimal("0.2")
LARGE_CHANGE_MIN_BASE = Decimal(10_000)

_CODE_ORDER = list(SnapshotIssueCode)

BASE_SYMBOL = "\u20bd"  # the base currency is RUB everywhere today


def _format_base(value: Decimal, signed: bool = False) -> str:
    """Format a base-currency amount like the frontend (en-US): "-₽1,235".

    Half-up rounding to whole units (no decimals), thousands separators, ASCII hyphen before
    the symbol.
    With `signed`, positive amounts get an explicit "+" (like signDisplay exceptZero).
    A value that rounds to zero carries no sign at all.
    """
    rounded = value.quantize(Decimal(1), rounding=ROUND_HALF_UP)
    sign = "-" if rounded < 0 else ("+" if signed and rounded > 0 else "")
    return f"{sign}{BASE_SYMBOL}{abs(rounded):,.0f}"


@dataclass(frozen=True)
class IssueItem:
    position_id: int | None
    asset_class: AssetClass
    value_base: Decimal


@dataclass(frozen=True)
class IssuePosition:
    name: str
    is_active: bool


def is_large_change(previous: Decimal, current: Decimal) -> bool:
    """|delta| >= 20% of |previous| and >= 10,000 base units. With a zero previous value the
    percentage test is trivially met, so only the absolute threshold decides."""
    delta = abs(current - previous)
    return delta >= LARGE_CHANGE_RATIO * abs(previous) and delta >= LARGE_CHANGE_MIN_BASE


def compute_issues(
    *,
    items: Iterable[IssueItem],
    previous_items: Iterable[IssueItem] | None,
    positions: Mapping[int, IssuePosition],
    is_draft: bool,
    is_checkin_draft: bool,
) -> list[SnapshotIssue]:
    """Issues for one snapshot, ordered by code then position id.

    `previous_items` are the items of the previous final snapshot (None if there is none).
    `is_draft` enables archived_position; `is_checkin_draft` (a draft that is not a reopened
    final snapshot) enables missing_position.
    Legacy per-class items (no position) never produce issues: their AR line is netted.
    """
    items = list(items)
    found: list[SnapshotIssue] = []

    def name_of(position_id: int) -> str:
        position = positions.get(position_id)
        return position.name if position else f"Position {position_id}"

    previous_by_position = {
        i.position_id: i.value_base for i in (previous_items or []) if i.position_id is not None
    }
    for item in items:
        if item.position_id is None:
            continue
        name = name_of(item.position_id)
        if item.asset_class != AssetClass.LIABILITY and item.value_base < 0:
            found.append(
                SnapshotIssue(
                    code=SnapshotIssueCode.NEGATIVE_BALANCE,
                    position_id=item.position_id,
                    message=f"{name} has a negative balance ({_format_base(item.value_base)}).",
                )
            )
        previous = previous_by_position.get(item.position_id)
        if previous is not None and is_large_change(previous, item.value_base):
            delta = item.value_base - previous
            found.append(
                SnapshotIssue(
                    code=SnapshotIssueCode.LARGE_CHANGE,
                    position_id=item.position_id,
                    message=(
                        f"{name} changed by {_format_base(delta, signed=True)} "
                        "since the previous snapshot "
                        f"({_format_base(previous)} to {_format_base(item.value_base)})."
                    ),
                )
            )
        position = positions.get(item.position_id)
        if is_draft and position is not None and not position.is_active:
            found.append(
                SnapshotIssue(
                    code=SnapshotIssueCode.ARCHIVED_POSITION,
                    position_id=item.position_id,
                    message=f"{name} is archived but still has a row.",
                )
            )

    if is_checkin_draft:
        present = {i.position_id for i in items}
        for position_id, position in positions.items():
            if position.is_active and position_id not in present:
                found.append(
                    SnapshotIssue(
                        code=SnapshotIssueCode.MISSING_POSITION,
                        position_id=position_id,
                        message=f"{position.name} has no row in this check-in.",
                    )
                )

    found.sort(key=lambda issue: (_CODE_ORDER.index(issue.code), issue.position_id or 0))
    return found
