"""Phase 5 migration: price_origin backfill and a downgrade/upgrade round trip."""

from alembic.config import Config
from sqlalchemy import Connection, text

from alembic import command
from app.db import engine
from tests.conftest import BACKEND_DIR

PREVIOUS_HEAD = "e7a4c9b2d1f6"


def _seed_positions(conn: Connection) -> None:
    for ticker, name in (
        ("AAA", "Same"),
        ("BBB", "Changed"),
        ("CCC", "Fresh"),
        ("DDD", "Typed"),
        ("EEE", "Nullprev"),
    ):
        conn.execute(
            text(
                "INSERT INTO instruments (asset_class, ticker, name, ccy)"
                " VALUES ('share', :t, :n, 'RUB')"
            ),
            {"t": ticker, "n": name},
        )
    conn.execute(
        text(
            "INSERT INTO positions (name, asset_class, ccy, instrument_id)"
            " SELECT i.name, 'share', 'RUB', i.id FROM instruments i"
        )
    )
    conn.execute(
        text("INSERT INTO positions (name, asset_class, ccy) VALUES ('Cash', 'bank_cash', 'RUB')")
    )


def _snapshot(conn: Connection, date: str, status: str) -> None:
    conn.execute(
        text("INSERT INTO snapshots (date, status, source) VALUES (:d, :s, 'app')"),
        {"d": date, "s": status},
    )


def _item(conn: Connection, date: str, name: str, price: str | None) -> None:
    conn.execute(
        text(
            "INSERT INTO snapshot_items (snapshot_id, position_id, asset_class, qty, price, ccy,"
            " fx_rate, value_ccy, value_base)"
            " SELECT s.id, p.id, p.asset_class, :q, :p, 'RUB', 1, 10, 10"
            " FROM snapshots s, positions p WHERE s.date = :d AND p.name = :n"
        ),
        {"d": date, "n": name, "p": price, "q": None if price is None else "1"},
    )


def _origins(conn: Connection) -> dict[tuple[str, str | None], tuple[str | None, str | None]]:
    rows = conn.execute(
        text(
            "SELECT s.date::text, p.name, si.price_origin::text, si.price_date::text"
            " FROM snapshot_items si JOIN snapshots s ON s.id = si.snapshot_id"
            " LEFT JOIN positions p ON p.id = si.position_id"
        )
    )
    return {(date, name): (origin, price_date) for date, name, origin, price_date in rows}


def test_migration_backfill() -> None:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    command.downgrade(config, PREVIOUS_HEAD)
    try:
        with engine.begin() as conn:
            _seed_positions(conn)
            _snapshot(conn, "2026-01-03", "final")
            _snapshot(conn, "2026-01-10", "final")
            _snapshot(conn, "2026-01-17", "draft")
            for date in ("2026-01-03", "2026-01-10"):
                _item(conn, date, "Same", "10")
                _item(conn, date, "Changed", "20")
                _item(conn, date, "Fresh", "7")
                _item(conn, date, "Cash", None)
            # A legacy per-class row: no position, no price.
            conn.execute(
                text(
                    "INSERT INTO snapshot_items (snapshot_id, asset_class, ccy, fx_rate,"
                    " value_ccy, value_base)"
                    " SELECT id, 'share', 'RUB', 1, 10, 10 FROM snapshots WHERE date = '2026-01-03'"
                )
            )
            _item(conn, "2026-01-17", "Same", "10")  # equals last final week: still carried
            _item(conn, "2026-01-17", "Changed", "21")  # typed in this draft: manual
            _item(
                conn, "2026-01-17", "Fresh", "0"
            )  # zeroed placeholder, even with a previous price: carried
            _item(conn, "2026-01-17", "Typed", "5")  # no previous row, typed price: manual
            _item(conn, "2026-01-03", "Nullprev", None)  # previous row without a price
            _item(conn, "2026-01-10", "Nullprev", None)
            _item(conn, "2026-01-17", "Nullprev", "0")  # draft price 0: carried
            _item(conn, "2026-01-17", "Cash", None)
        command.upgrade(config, "head")
        with engine.connect() as conn:
            origins = _origins(conn)
    finally:
        command.upgrade(config, "head")
    assert origins == {
        ("2026-01-03", "Same"): ("manual", None),
        ("2026-01-03", "Changed"): ("manual", None),
        ("2026-01-03", "Fresh"): ("manual", None),
        ("2026-01-03", "Cash"): (None, None),
        ("2026-01-03", None): (None, None),
        ("2026-01-10", "Same"): ("manual", None),
        ("2026-01-10", "Changed"): ("manual", None),
        ("2026-01-10", "Fresh"): ("manual", None),
        ("2026-01-10", "Cash"): (None, None),
        ("2026-01-17", "Same"): ("carried", None),
        ("2026-01-17", "Changed"): ("manual", None),
        ("2026-01-17", "Fresh"): ("carried", None),
        ("2026-01-17", "Typed"): ("manual", None),
        ("2026-01-03", "Nullprev"): (None, None),
        ("2026-01-10", "Nullprev"): (None, None),
        ("2026-01-17", "Nullprev"): ("carried", None),
        ("2026-01-17", "Cash"): (None, None),
    }


def test_migration_backfills_a_reopened_week_as_manual() -> None:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    command.downgrade(config, PREVIOUS_HEAD)
    try:
        with engine.begin() as conn:
            _seed_positions(conn)
            _snapshot(conn, "2026-01-03", "final")
            _snapshot(conn, "2026-01-10", "draft")  # reopened: has a revision row
            _item(conn, "2026-01-03", "Same", "10")
            _item(conn, "2026-01-10", "Same", "10")
            conn.execute(
                text(
                    "INSERT INTO snapshot_revisions (snapshot_id, reason, items_before)"
                    " SELECT id, 'typo', '[]' FROM snapshots WHERE date = '2026-01-10'"
                )
            )
        command.upgrade(config, "head")
        with engine.connect() as conn:
            origins = _origins(conn)
    finally:
        command.upgrade(config, "head")
    assert origins[("2026-01-10", "Same")] == ("manual", None)


def test_downgrade_drops_the_phase_5_objects_and_upgrade_restores_them() -> None:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    command.downgrade(config, PREVIOUS_HEAD)
    try:
        with engine.connect() as conn:
            columns = conn.execute(
                text(
                    "SELECT column_name FROM information_schema.columns"
                    " WHERE table_name = 'snapshot_items' AND column_name LIKE 'price_%'"
                )
            ).all()
            tables = conn.execute(
                text("SELECT to_regclass('public.instrument_prices')::text")
            ).scalar_one()
            types = conn.execute(
                text("SELECT typname FROM pg_type WHERE typname = 'price_origin'")
            ).all()
        assert columns == [] and tables is None and types == []
    finally:
        command.upgrade(config, "head")
    with engine.connect() as conn:
        yahoo = conn.execute(
            text(
                "SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid"
                " WHERE t.typname = 'price_source' AND e.enumlabel = 'yahoo'"
            )
        ).all()
    assert yahoo
