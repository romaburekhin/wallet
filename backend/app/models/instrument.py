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
    Numeric,
    String,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base
from app.models.types import asset_class_enum, price_source_enum
from app.schemas.enums import AssetClass, PriceSource


class Instrument(Base):
    __tablename__ = "instruments"
    __table_args__ = (
        CheckConstraint(
            "asset_class IN ('share', 'bond', 'fund', 'crypto')", name="security_asset_class"
        ),
        CheckConstraint(
            "asset_class = 'bond' OR"
            " (maturity_date IS NULL AND put_date IS NULL AND call_date IS NULL)",
            name="bond_dates_only_on_bonds",
        ),
        UniqueConstraint("ticker", "ccy", name="uq_instruments_ticker_ccy"),
        # NULL external_id values never collide (Postgres treats NULLs as distinct).
        UniqueConstraint(
            "price_source", "external_id", name="uq_instruments_price_source_external_id"
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    asset_class: Mapped[AssetClass] = mapped_column(asset_class_enum())
    ticker: Mapped[str] = mapped_column(String)
    isin: Mapped[str | None] = mapped_column(String)
    name: Mapped[str] = mapped_column(String)
    ccy: Mapped[str] = mapped_column(ForeignKey("currencies.code"))
    face_value: Mapped[Decimal | None] = mapped_column(Numeric(20, 4))
    price_source: Mapped[PriceSource] = mapped_column(
        price_source_enum(), server_default=text("'manual'")
    )
    external_id: Mapped[str | None] = mapped_column(String)
    maturity_date: Mapped[dt.date | None] = mapped_column(Date)
    put_date: Mapped[dt.date | None] = mapped_column(Date)
    call_date: Mapped[dt.date | None] = mapped_column(Date)
    dates_manual: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    """True once a date was typed by hand: a price refresh then leaves all three alone."""


class InstrumentPrice(Base):
    """Cache of fetched quotes: one per (instrument, snapshot date asked for, source), so a second
    refresh of the same week does not call the provider again. Quotes are stored as the provider
    gave them (their own currency); conversion happens when a row is written."""

    __tablename__ = "instrument_prices"
    __table_args__ = (
        UniqueConstraint("instrument_id", "date", "source", name="uq_instrument_prices_key"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    instrument_id: Mapped[int] = mapped_column(
        ForeignKey("instruments.id", ondelete="CASCADE"), index=True
    )
    date: Mapped[dt.date] = mapped_column(Date)
    """The snapshot date the quote was asked for."""
    source: Mapped[PriceSource] = mapped_column(price_source_enum())
    price: Mapped[Decimal] = mapped_column(Numeric(24, 8))
    ccy: Mapped[str] = mapped_column(ForeignKey("currencies.code"))
    price_date: Mapped[dt.date] = mapped_column(Date)
    """The quote's own trading day, on or before `date`."""
    face_value: Mapped[Decimal | None] = mapped_column(Numeric(20, 4))
    at_face_value: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    fetched_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
