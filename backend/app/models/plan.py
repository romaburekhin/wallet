import datetime as dt
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Integer,
    Numeric,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base


class Plan(Base):
    """A year's plan parameters; the planned path itself is computed, never stored."""

    __tablename__ = "plans"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    year: Mapped[int] = mapped_column(Integer, unique=True)
    start_value: Mapped[Decimal] = mapped_column(Numeric(20, 4))
    annual_rate: Mapped[Decimal] = mapped_column(Numeric(8, 6))
    tax_factor: Mapped[Decimal] = mapped_column(Numeric(8, 6))
    monthly_contribution: Mapped[Decimal] = mapped_column(Numeric(20, 4))
    created_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    months: Mapped[list["PlanMonth"]] = relationship(
        back_populates="plan", cascade="all, delete-orphan", passive_deletes=True
    )


class PlanMonth(Base):
    """Per-month inputs; a row exists only while at least one input is set."""

    __tablename__ = "plan_months"
    __table_args__ = (
        UniqueConstraint("plan_id", "month", name="uq_plan_months_plan_month"),
        CheckConstraint("month BETWEEN 1 AND 12", name="month_range"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    plan_id: Mapped[int] = mapped_column(ForeignKey("plans.id", ondelete="CASCADE"))
    month: Mapped[int] = mapped_column(Integer)
    contribution: Mapped[Decimal | None] = mapped_column(Numeric(20, 4))
    portfolio_fact: Mapped[Decimal | None] = mapped_column(Numeric(20, 4))

    plan: Mapped[Plan] = relationship(back_populates="months")
