from datetime import date, datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Identity,
    SmallInteger,
    String,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base
from app.models.types import asset_class_enum
from app.schemas.enums import AssetClass


class Position(Base):
    __tablename__ = "positions"
    __table_args__ = (
        CheckConstraint(
            "(asset_class IN ('share', 'bond', 'fund', 'crypto')) = (instrument_id IS NOT NULL)",
            name="instrument_iff_security",
        ),
        CheckConstraint(
            "asset_class = 'deposit' OR maturity_date IS NULL",
            name="maturity_date_only_on_deposits",
        ),
        CheckConstraint("return_pct BETWEEN 0 AND 100", name="return_pct_range"),
        CheckConstraint(
            "asset_class = 'receivable' OR return_pct = 100",
            name="return_pct_only_on_receivables",
        ),
        UniqueConstraint(
            "name",
            "institution",
            "ccy",
            name="uq_positions_name_institution_ccy",
            postgresql_nulls_not_distinct=True,  # a NULL institution still collides
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    name: Mapped[str] = mapped_column(String)
    asset_class: Mapped[AssetClass] = mapped_column(asset_class_enum())
    ccy: Mapped[str] = mapped_column(ForeignKey("currencies.code"))
    institution: Mapped[str | None] = mapped_column(String)
    instrument_id: Mapped[int | None] = mapped_column(ForeignKey("instruments.id"))
    counterparty: Mapped[str | None] = mapped_column(String)
    in_invest_portfolio: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    comment: Mapped[str | None] = mapped_column(String)
    maturity_date: Mapped[date | None] = mapped_column(Date)
    return_pct: Mapped[int] = mapped_column(SmallInteger, server_default=text("100"), default=100)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
