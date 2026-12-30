import datetime as dt
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Numeric,
    SmallInteger,
    String,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base
from app.models.position import Position
from app.models.types import (
    asset_class_enum,
    price_origin_enum,
    snapshot_source_enum,
    snapshot_status_enum,
)
from app.schemas.enums import AssetClass, PriceOrigin, SnapshotSource, SnapshotStatus


class Snapshot(Base):
    __tablename__ = "snapshots"
    __table_args__ = (
        # At most one draft at a time (the weekly check-in is a single working copy).
        Index(
            "uq_snapshots_one_draft",
            "status",
            unique=True,
            postgresql_where=text("status = 'draft'"),
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    date: Mapped[dt.date] = mapped_column(Date, unique=True)
    status: Mapped[SnapshotStatus] = mapped_column(snapshot_status_enum())
    source: Mapped[SnapshotSource] = mapped_column(snapshot_source_enum())
    note: Mapped[str | None] = mapped_column(String)
    created_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    finalized_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))

    items: Mapped[list["SnapshotItem"]] = relationship(
        back_populates="snapshot", cascade="all, delete-orphan", passive_deletes=True
    )


class SnapshotItem(Base):
    __tablename__ = "snapshot_items"
    __table_args__ = (
        UniqueConstraint("snapshot_id", "position_id", name="uq_snapshot_items_snapshot_position"),
        CheckConstraint("fx_rate > 0", name="fx_rate_positive"),
        CheckConstraint(
            "asset_class <> 'liability' OR value_ccy <= 0", name="liability_not_positive"
        ),
        CheckConstraint("return_pct BETWEEN 0 AND 100", name="return_pct_range"),
        CheckConstraint(
            "asset_class = 'receivable' OR return_pct = 100",
            name="return_pct_only_on_receivables",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    snapshot_id: Mapped[int] = mapped_column(ForeignKey("snapshots.id", ondelete="CASCADE"))
    # NULL only for legacy_import snapshots (per-asset-class aggregates, no positions).
    position_id: Mapped[int | None] = mapped_column(ForeignKey("positions.id"))
    # Copied from the position: a position's class may change later, history must not.
    asset_class: Mapped[AssetClass] = mapped_column(asset_class_enum())
    qty: Mapped[Decimal | None] = mapped_column(Numeric(24, 8))
    price: Mapped[Decimal | None] = mapped_column(Numeric(24, 8))
    ccy: Mapped[str] = mapped_column(ForeignKey("currencies.code"))
    fx_rate: Mapped[Decimal] = mapped_column(Numeric(20, 8))
    value_ccy: Mapped[Decimal] = mapped_column(Numeric(20, 4))
    value_base: Mapped[Decimal] = mapped_column(Numeric(20, 4))
    # The counted share of a receivable, frozen per week; 100 for every other class.
    return_pct: Mapped[int] = mapped_column(SmallInteger, server_default=text("100"), default=100)
    # Frozen per week: copied from the position when the row is written, so toggling the
    # position later does not rewrite past weeks. Always false for legacy per-class rows.
    in_invest_portfolio: Mapped[bool] = mapped_column(
        Boolean, server_default=text("false"), default=False
    )

    # Where the price came from and the quote's own date; NULL for balance rows, legacy per-class
    # rows and weeks that predate phase 5 without a price.
    price_origin: Mapped[PriceOrigin | None] = mapped_column(price_origin_enum())
    price_date: Mapped[dt.date | None] = mapped_column(Date)

    snapshot: Mapped[Snapshot] = relationship(back_populates="items")
    position: Mapped[Position | None] = relationship()


class SnapshotRevision(Base):
    """Log entry written when a final snapshot is reopened for editing."""

    __tablename__ = "snapshot_revisions"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    snapshot_id: Mapped[int] = mapped_column(ForeignKey("snapshots.id", ondelete="RESTRICT"))
    reopened_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    reason: Mapped[str] = mapped_column(String)
    # finalized_at before the reopen, restored if the edit is cancelled.
    finalized_at_before: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    # Set when the edit was cancelled (the draft was discarded and the snapshot restored).
    cancelled_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    # The items as they were before reopening; Decimals are serialized as strings.
    items_before: Mapped[list[dict]] = mapped_column(JSONB)
