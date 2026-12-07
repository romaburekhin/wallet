import datetime as dt

from sqlalchemy import CheckConstraint, DateTime, SmallInteger, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class AppState(Base):
    """The single row that says what the database holds: `fresh`, `demo` or `own`
    (see `app.schemas.enums.DataMode`)."""

    __tablename__ = "app_state"
    __table_args__ = (
        CheckConstraint("id = 1", name="single_row"),
        CheckConstraint("data_mode IN ('fresh', 'demo', 'own')", name="data_mode_values"),
    )

    id: Mapped[int] = mapped_column(SmallInteger, primary_key=True, autoincrement=False)
    data_mode: Mapped[str] = mapped_column(Text)
    demo_seeded_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
