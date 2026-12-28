"""Bond dates migration: a downgrade/upgrade round trip that keeps the instruments."""

from alembic.config import Config
from sqlalchemy import text

from alembic import command
from app.db import engine
from tests.conftest import BACKEND_DIR

PREVIOUS_HEAD = "b6e1a8d4c3f7"
NEW_COLUMNS = {"maturity_date", "put_date", "call_date", "dates_manual"}


def _columns() -> set[str]:
    with engine.connect() as conn:
        return set(
            conn.execute(
                text(
                    "SELECT column_name FROM information_schema.columns"
                    " WHERE table_name = 'instruments'"
                )
            ).scalars()
        )


def test_downgrade_and_upgrade() -> None:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    command.downgrade(config, PREVIOUS_HEAD)
    try:
        assert not NEW_COLUMNS & _columns()
        with engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO instruments (asset_class, ticker, name, ccy)"
                    " VALUES ('bond', 'TBOND', 'Test bond', 'RUB')"
                )
            )
    finally:
        command.upgrade(config, "head")
    assert _columns() >= NEW_COLUMNS
    with engine.connect() as conn:
        row = conn.execute(
            text("SELECT maturity_date, put_date, call_date, dates_manual FROM instruments")
        ).one()
    assert tuple(row) == (None, None, None, False)
