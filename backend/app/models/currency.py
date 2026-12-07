from sqlalchemy import CHAR, Boolean, Index, String, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class Currency(Base):
    __tablename__ = "currencies"
    __table_args__ = (
        # Exactly one base currency: at most one row may have is_base = true.
        Index("uq_currencies_is_base", "is_base", unique=True, postgresql_where=text("is_base")),
    )

    code: Mapped[str] = mapped_column(CHAR(3), primary_key=True)
    name: Mapped[str] = mapped_column(String)
    is_base: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
