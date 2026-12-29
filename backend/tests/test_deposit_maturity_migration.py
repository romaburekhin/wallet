"""Deposit maturity migration: a downgrade/upgrade round trip that keeps the positions."""

from alembic.config import Config
from sqlalchemy import text

from alembic import command
from app.db import engine
from tests.conftest import BACKEND_DIR

PREVIOUS_HEAD = "c9d4a2f7e1b8"


def _has_column() -> bool:
    with engine.connect() as conn:
        return (
            conn.execute(
                text(
                    "SELECT 1 FROM information_schema.columns"
                    " WHERE table_name = 'positions' AND column_name = 'maturity_date'"
                )
            ).first()
            is not None
        )


def test_downgrade_and_upgrade() -> None:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    command.downgrade(config, PREVIOUS_HEAD)
    try:
        assert not _has_column()
        with engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO positions (name, asset_class, ccy)"
                    " VALUES ('Test deposit', 'deposit', 'RUB')"
                )
            )
    finally:
        command.upgrade(config, "head")
    assert _has_column()
    with engine.connect() as conn:
        assert conn.execute(text("SELECT maturity_date FROM positions")).scalar_one() is None
