import datetime as dt
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Date,
    ForeignKey,
    Identity,
    Numeric,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base
from app.models.types import fx_source_enum
from app.schemas.enums import FxSource


class FxRate(Base):
    __tablename__ = "fx_rates"
    __table_args__ = (
        UniqueConstraint("date", "ccy", name="uq_fx_rates_date_ccy"),
        CheckConstraint("rate_to_base > 0", name="rate_positive"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    date: Mapped[dt.date] = mapped_column(Date)
    ccy: Mapped[str] = mapped_column(ForeignKey("currencies.code"))
    rate_to_base: Mapped[Decimal] = mapped_column(Numeric(20, 8))
    source: Mapped[FxSource] = mapped_column(fx_source_enum())
