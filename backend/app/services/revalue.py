"""Carry a position's currency change into the open check-in draft.

A "check-in draft" is a draft without a `snapshot_revisions` row. A reopened final snapshot is
also a draft but is a record of the past, so it is never touched, nor are final snapshots.
"""

from collections.abc import Collection

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Currency, FxRate, Position, Snapshot, SnapshotItem, SnapshotRevision
from app.schemas.enums import SnapshotStatus
from app.services.errors import ValidationFailed
from app.services.fx import require_rate
from app.services.valuation import value_base_of

# NUMERIC(20,4) holds |value| < 10^16.
_MAX_VALUE = 10**16


def open_checkin_draft(session: Session) -> Snapshot | None:
    has_revision = select(SnapshotRevision.id).where(SnapshotRevision.snapshot_id == Snapshot.id)
    return session.scalar(
        select(Snapshot).where(Snapshot.status == SnapshotStatus.DRAFT, ~has_revision.exists())
    )


def set_row_share(session: Session, item: SnapshotItem, return_pct: int) -> None:
    """Give a draft row a new return share and revalue it at the row's own rate."""
    value_base = value_base_of(item.value_ccy, item.fx_rate, return_pct)
    if abs(value_base) >= _MAX_VALUE:
        raise ValidationFailed("Value is too large with this chance of return")
    item.return_pct = return_pct
    item.value_base = value_base


def revalue_draft_rows(session: Session, positions: Collection[Position]) -> None:
    """Switch the draft rows of `positions` to each position's (already changed) currency.

    qty, price and value_ccy are kept; fx_rate is the new currency's rate on the draft date
    and value_base is recomputed. Raises MissingFxRate if that rate is absent, so the caller
    must roll back.
    """
    if not positions:
        return
    draft = open_checkin_draft(session)
    if draft is None:
        return
    by_id = {position.id: position for position in positions}
    items = list(
        session.scalars(
            select(SnapshotItem).where(
                SnapshotItem.snapshot_id == draft.id, SnapshotItem.position_id.in_(by_id)
            )
        )
    )
    if not items:
        return
    base_ccy = session.scalar(select(Currency.code).where(Currency.is_base.is_(True)))
    if base_ccy is None:
        raise RuntimeError("No base currency configured")
    rates = {
        ccy: rate
        for ccy, rate in session.execute(
            select(FxRate.ccy, FxRate.rate_to_base).where(FxRate.date == draft.date)
        )
    }
    for item in items:
        assert item.position_id is not None
        ccy = by_id[item.position_id].ccy
        if ccy == item.ccy:
            continue
        fx_rate = require_rate(rates, ccy, draft.date, base_ccy)
        value_base = value_base_of(item.value_ccy, fx_rate, item.return_pct)
        if abs(value_base) >= _MAX_VALUE:
            raise ValidationFailed(f"Value is too large in {base_ccy} at the {ccy} rate")
        item.ccy = ccy
        item.fx_rate = fx_rate
        item.value_base = value_base
