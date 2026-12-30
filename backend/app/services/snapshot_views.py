"""Read models for snapshots: summaries and details with aggregates computed from items."""

from collections import defaultdict

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Position, Snapshot, SnapshotItem, SnapshotRevision
from app.schemas.enums import SnapshotStatus
from app.schemas.snapshot import (
    AssetClassTotal,
    CurrencyTotal,
    SnapshotDetail,
    SnapshotItemRead,
    SnapshotSummary,
    SnapshotTotals,
)
from app.services import snapshots as calc
from app.services.errors import NotFound
from app.services.issues import IssueItem, IssuePosition, compute_issues


def _summary_fields(snapshot: Snapshot, items: list[SnapshotItem]) -> dict:
    totals = calc.compute_totals(items)
    return {
        "id": snapshot.id,
        "date": snapshot.date,
        "status": snapshot.status,
        "source": snapshot.source,
        "note": snapshot.note,
        "totals": SnapshotTotals(
            assets_base=totals.assets_base,
            liabilities_base=totals.liabilities_base,
            net_worth_base=totals.net_worth_base,
        ),
    }


def list_summaries(session: Session) -> list[SnapshotSummary]:
    """All snapshots, newest first."""
    snapshots = list(session.scalars(select(Snapshot).order_by(Snapshot.date.desc())))
    items_by_snapshot: dict[int, list[SnapshotItem]] = defaultdict(list)
    for item in session.scalars(select(SnapshotItem)):
        items_by_snapshot[item.snapshot_id].append(item)
    return [
        SnapshotSummary(**_summary_fields(snapshot, items_by_snapshot[snapshot.id]))
        for snapshot in snapshots
    ]


def previous_final_id(session: Session, snapshot: Snapshot) -> int | None:
    """Latest final snapshot dated before this one.

    Only final snapshots count: while an older final snapshot is reopened (a draft), the later
    finals' previous_id and large_change comparisons skip it until it is finalized again.
    """
    return session.scalar(
        select(Snapshot.id)
        .where(Snapshot.status == SnapshotStatus.FINAL, Snapshot.date < snapshot.date)
        .order_by(Snapshot.date.desc())
        .limit(1)
    )


def _issue_items(items: list[SnapshotItem]) -> list[IssueItem]:
    return [IssueItem(i.position_id, i.asset_class, i.value_base) for i in items]


def get_detail(session: Session, snapshot_id: int) -> SnapshotDetail:
    snapshot = session.get(Snapshot, snapshot_id)
    if snapshot is None:
        raise NotFound(f"Snapshot {snapshot_id} not found")
    rows = session.execute(
        select(SnapshotItem, Position.name)
        .outerjoin(Position, Position.id == SnapshotItem.position_id)
        .where(SnapshotItem.snapshot_id == snapshot_id)
        .order_by(SnapshotItem.asset_class, Position.name, SnapshotItem.id)
    ).all()
    items = [item for item, _ in rows]
    previous_id = previous_final_id(session, snapshot)
    previous_items = (
        list(session.scalars(select(SnapshotItem).where(SnapshotItem.snapshot_id == previous_id)))
        if previous_id is not None
        else None
    )
    positions = {
        p.id: IssuePosition(p.name, p.is_active) for p in session.scalars(select(Position))
    }
    is_draft = snapshot.status == SnapshotStatus.DRAFT
    reopened = (
        session.scalar(
            select(SnapshotRevision.id).where(SnapshotRevision.snapshot_id == snapshot_id).limit(1)
        )
        is not None
    )
    return SnapshotDetail(
        **_summary_fields(snapshot, items),
        items=[
            SnapshotItemRead(
                id=item.id,
                position_id=item.position_id,
                position_name=name,
                asset_class=item.asset_class,
                qty=item.qty,
                price=item.price,
                ccy=item.ccy,
                fx_rate=item.fx_rate,
                value_ccy=item.value_ccy,
                value_base=item.value_base,
                return_pct=item.return_pct,
                in_invest_portfolio=item.in_invest_portfolio,
                price_origin=item.price_origin,
                price_date=item.price_date,
            )
            for item, name in rows
        ],
        by_asset_class=[
            AssetClassTotal(asset_class=row.asset_class, value_base=row.value_base)
            for row in calc.breakdown_by_asset_class(items)
        ],
        by_currency=[
            CurrencyTotal(ccy=row.ccy, value_ccy=row.value_ccy, value_base=row.value_base)
            for row in calc.breakdown_by_currency(items)
        ],
        issues=compute_issues(
            items=_issue_items(items),
            previous_items=_issue_items(previous_items) if previous_items is not None else None,
            positions=positions,
            is_draft=is_draft,
            is_checkin_draft=is_draft and not reopened,
        ),
        previous_id=previous_id,
        reopened=is_draft and reopened,
    )
