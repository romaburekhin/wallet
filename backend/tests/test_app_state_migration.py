"""App state migration: a database in use becomes `own`, an empty one `fresh`."""

import pytest
from alembic.config import Config
from sqlalchemy import Connection, text
from sqlalchemy.exc import IntegrityError

from alembic import command
from app.db import engine
from tests.conftest import BACKEND_DIR

PREVIOUS_HEAD = "a9d3f5b7c2e1"


def _config() -> Config:
    return Config(str(BACKEND_DIR / "alembic.ini"))


def _state() -> tuple[str, object]:
    with engine.connect() as conn:
        row = conn.execute(text("SELECT data_mode, demo_seeded_at FROM app_state")).one()
    return row[0], row[1]


def _migrate_with(fill) -> tuple[str, object]:
    """Downgrade to the previous head, run `fill(conn)`, upgrade, read the state, and leave
    the database at head with the test's default state (`own`, see conftest)."""
    config = _config()
    command.downgrade(config, PREVIOUS_HEAD)
    try:
        with engine.begin() as conn:
            fill(conn)
        command.upgrade(config, "head")
        return _state()
    finally:
        command.upgrade(config, "head")


def _snapshot(conn: Connection) -> None:
    conn.execute(
        text(
            "INSERT INTO snapshots (date, status, source)"
            " VALUES ('2026-01-03', 'final', 'legacy_import')"
        )
    )


def _position(conn: Connection) -> None:
    conn.execute(
        text("INSERT INTO positions (name, asset_class, ccy) VALUES ('Cash', 'bank_cash', 'RUB')")
    )


def _fx_rate(conn: Connection) -> None:
    conn.execute(
        text(
            "INSERT INTO fx_rates (date, ccy, rate_to_base, source)"
            " VALUES ('2026-01-03', 'USD', 90, 'manual')"
        )
    )


def _category(conn: Connection) -> None:
    conn.execute(text("INSERT INTO income_categories (name, default_ccy) VALUES ('Rent', 'RUB')"))


def _clear(conn: Connection) -> None:
    conn.execute(text("TRUNCATE snapshots, positions, fx_rates RESTART IDENTITY CASCADE"))
    conn.execute(text("DELETE FROM income_categories WHERE name = 'Rent'"))


def test_migration_sets_own_when_data_exists() -> None:
    mode, _ = _migrate_with(_snapshot)
    assert mode == "own"
    with engine.begin() as conn:
        _clear(conn)
    mode, _ = _migrate_with(_position)  # a position and no snapshot
    assert mode == "own"
    with engine.begin() as conn:
        _clear(conn)


@pytest.mark.parametrize("fill", [_fx_rate, _category], ids=["fx_rates", "extra_category"])
def test_migration_sets_own_for_any_other_data(fill) -> None:
    mode, _ = _migrate_with(fill)
    assert mode == "own"
    with engine.begin() as conn:
        _clear(conn)


def test_migration_sets_fresh_when_empty() -> None:
    mode, seeded_at = _migrate_with(lambda conn: None)
    assert mode == "fresh"
    assert seeded_at is None


def test_single_row() -> None:
    with pytest.raises(IntegrityError), engine.begin() as conn:
        conn.execute(text("INSERT INTO app_state (id, data_mode) VALUES (2, 'own')"))
    with pytest.raises(IntegrityError), engine.begin() as conn:
        conn.execute(text("UPDATE app_state SET data_mode = 'weird'"))
