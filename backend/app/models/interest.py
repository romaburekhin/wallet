import datetime as dt
from decimal import Decimal

from sqlalchemy import (
    CHAR,
    BigInteger,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Numeric,
    Text,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class IncomeCategory(Base):
    """A kind of payout (coupons, a deposit, ...). User data: no code branches on it."""

    __tablename__ = "income_categories"
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    name: Mapped[str] = mapped_column(Text)
    default_ccy: Mapped[str] = mapped_column(CHAR(3), ForeignKey("currencies.code"))
    created_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class InterestEntry(Base):
    """One payout. `rate` is null if and only if `ccy` is the base currency; the value in the
    base currency is computed on read, never stored."""

    __tablename__ = "interest_entries"
    __table_args__ = (
        CheckConstraint("rate IS NULL OR rate > 0", name="rate_positive"),
        Index("ix_interest_entries_date", "date"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    date: Mapped[dt.date] = mapped_column(Date)
    category_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("income_categories.id", ondelete="RESTRICT")
    )
    amount: Mapped[Decimal] = mapped_column(Numeric(20, 4))
    ccy: Mapped[str] = mapped_column(CHAR(3), ForeignKey("currencies.code"))
    rate: Mapped[Decimal | None] = mapped_column(Numeric(20, 8))
    note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


Index("uq_income_categories_name_lower", func.lower(IncomeCategory.name), unique=True)
