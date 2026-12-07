"""History series computed from final snapshots' items (never stored)."""

import calendar
import datetime as dt
from decimal import Decimal

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.models import Instrument, Plan, PlanMonth, Position, Snapshot, SnapshotItem
from app.schemas.enums import AssetClass, FactSource, SnapshotStatus
from app.schemas.history import (
    AssetClassHistoryPoint,
    InvestAsset,
    InvestAssetHistory,
    InvestAssetValue,
    InvestAssetWeek,
    InvestPortfolioPoint,
)
from app.schemas.snapshot import AssetClassTotal
from app.services import snapshots as calc
from app.services.plans import money


def by_asset_class(session: Session) -> list[AssetClassHistoryPoint]:
    """Final snapshots, oldest first, each with its per-class totals. One query: items are
    joined to the final snapshots and grouped in Python."""
    rows = session.execute(
        select(Snapshot.id, Snapshot.date, SnapshotItem)
        .outerjoin(SnapshotItem, SnapshotItem.snapshot_id == Snapshot.id)
        .where(Snapshot.status == SnapshotStatus.FINAL)
        .order_by(Snapshot.date, Snapshot.id)
    )
    grouped: dict[int, tuple[dt.date, list[SnapshotItem]]] = {}
    for snapshot_id, date, item in rows:
        _, items = grouped.setdefault(snapshot_id, (date, []))
        if item is not None:
            items.append(item)
    return [
        AssetClassHistoryPoint(
            snapshot_id=snapshot_id,
            date=date,
            by_asset_class=[
                AssetClassTotal(asset_class=row.asset_class, value_base=row.value_base)
                for row in calc.breakdown_by_asset_class(items)
            ],
        )
        for snapshot_id, (date, items) in grouped.items()
    ]


def _invest_weeks(session: Session) -> list[tuple[int, dt.date, Decimal]]:
    """Snapshot weeks of the investment portfolio, oldest first, as (id, date, flagged total).

    Final weeks whose rows all have a position (an empty week or one with a per-class row is
    skipped). The total is the sum of the rows flagged in_invest_portfolio, which may be 0.
    Shared by `invest_portfolio` and `invest_by_asset` as the base week selection. They differ
    after it: `invest_portfolio` drops weeks in months that have a manual portfolio_fact,
    `invest_by_asset` keeps every one of these weeks.
    """
    rows = session.execute(
        select(
            Snapshot.id,
            Snapshot.date,
            func.count(SnapshotItem.id),
            func.count(SnapshotItem.position_id),
            func.coalesce(
                func.sum(SnapshotItem.value_base).filter(
                    SnapshotItem.in_invest_portfolio.is_(True)
                ),
                0,
            ),
        )
        .outerjoin(SnapshotItem, SnapshotItem.snapshot_id == Snapshot.id)
        .where(Snapshot.status == SnapshotStatus.FINAL)
        .group_by(Snapshot.id, Snapshot.date)
        .order_by(Snapshot.date)
    )
    return [
        (snapshot_id, date, Decimal(total))
        for snapshot_id, date, count, positional, total in rows
        if count and positional == count
    ]


_CLASS_ORDER = {asset_class: index for index, asset_class in enumerate(AssetClass)}


def invest_by_asset(session: Session) -> InvestAssetHistory:
    """The investment portfolio per asset for each week of `_invest_weeks`.

    Rows flagged in_invest_portfolio are summed per (asset key, row class); the key is the
    position's current instrument, or the position itself when it has none. A fixed number of
    queries regardless of the number of weeks.
    """
    weeks = _invest_weeks(session)
    if not weeks:
        return InvestAssetHistory(assets=[], weeks=[])
    week_ids = [snapshot_id for snapshot_id, _, _ in weeks]

    position_key = case((Position.instrument_id.is_(None), Position.id), else_=None)
    sums = session.execute(
        select(
            SnapshotItem.snapshot_id,
            Position.instrument_id,
            position_key,
            SnapshotItem.asset_class,
            func.sum(SnapshotItem.value_base),
        )
        .join(Position, Position.id == SnapshotItem.position_id)
        .where(SnapshotItem.snapshot_id.in_(week_ids), SnapshotItem.in_invest_portfolio.is_(True))
        .group_by(
            SnapshotItem.snapshot_id,
            Position.instrument_id,
            position_key,
            SnapshotItem.asset_class,
        )
    ).all()

    instrument_ids = {instrument_id for _, instrument_id, _, _, _ in sums if instrument_id}
    position_ids = {position_id for _, _, position_id, _, _ in sums if position_id}
    instruments = {
        instrument.id: instrument
        for instrument in session.scalars(
            select(Instrument).where(Instrument.id.in_(instrument_ids))
        )
    }
    positions = {
        position.id: position
        for position in session.scalars(select(Position).where(Position.id.in_(position_ids)))
    }

    assets: dict[str, InvestAsset] = {}
    values: dict[int, list[InvestAssetValue]] = {snapshot_id: [] for snapshot_id in week_ids}
    for snapshot_id, instrument_id, position_id, row_class, total in sums:
        if instrument_id:
            key = f"instrument:{instrument_id}"
            instrument = instruments[instrument_id]
            asset = InvestAsset(
                key=key,
                name=instrument.name,
                ticker=instrument.ticker,
                asset_class=instrument.asset_class,
            )
        else:
            key = f"position:{position_id}"
            position = positions[position_id]
            asset = InvestAsset(
                key=key, name=position.name, ticker=None, asset_class=position.asset_class
            )
        assets[key] = asset
        values[snapshot_id].append(
            InvestAssetValue(key=key, asset_class=row_class, value_base=money(Decimal(total)))
        )

    def asset_order(key: str) -> tuple[int, str, str]:
        asset = assets[key]
        return _CLASS_ORDER[asset.asset_class], asset.name, key

    return InvestAssetHistory(
        assets=sorted(assets.values(), key=lambda asset: asset_order(asset.key)),
        weeks=[
            InvestAssetWeek(
                snapshot_id=snapshot_id,
                date=date,
                assets=sorted(
                    values[snapshot_id],
                    key=lambda value: (*asset_order(value.key), _CLASS_ORDER[value.asset_class]),
                ),
            )
            for snapshot_id, date, _ in weeks
        ],
    )


def invest_portfolio(session: Session) -> list[InvestPortfolioPoint]:
    """The investment portfolio over time, oldest first.

    Snapshot points: the `_invest_weeks`, valued as the sum of their flagged rows. Manual points:
    each plan month's portfolio_fact, dated at the month's last final snapshot (any source) or
    the month's last day. A month with a manual fact shows only that point, so its weekly
    snapshot points are dropped.
    """
    finals = list(
        session.execute(
            select(Snapshot.id, Snapshot.date)
            .where(Snapshot.status == SnapshotStatus.FINAL)
            .order_by(Snapshot.date)
        )
    )
    last_final_by_month: dict[tuple[int, int], dt.date] = {}
    for _, date in finals:  # ascending: the last one wins
        last_final_by_month[(date.year, date.month)] = date

    manual: dict[tuple[int, int], InvestPortfolioPoint] = {}
    for year, month, value in session.execute(
        select(Plan.year, PlanMonth.month, PlanMonth.portfolio_fact)
        .join(PlanMonth, PlanMonth.plan_id == Plan.id)
        .where(PlanMonth.portfolio_fact.is_not(None))
    ):
        date = last_final_by_month.get(
            (year, month), dt.date(year, month, calendar.monthrange(year, month)[1])
        )
        manual[(year, month)] = InvestPortfolioPoint(
            date=date, value_base=money(value), source=FactSource.MANUAL
        )

    points = list(manual.values())
    for _, date, total in _invest_weeks(session):
        if (date.year, date.month) not in manual:
            points.append(
                InvestPortfolioPoint(date=date, value_base=money(total), source=FactSource.SNAPSHOT)
            )
    return sorted(points, key=lambda point: point.date)
