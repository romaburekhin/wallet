"""Return share migration: the downgrade leaves rows valid at 100%, the upgrade comes back."""

import json

from alembic.config import Config
from sqlalchemy import text

from alembic import command
from app.db import engine
from tests.conftest import BACKEND_DIR

PREVIOUS_HEAD = "a1f6c3d8b5e2"


def _columns() -> set[str]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT table_name FROM information_schema.columns WHERE column_name = 'return_pct'"
            )
        )
        return {row[0] for row in rows}


def _logged(value_base: str, **extra: int) -> str:
    row = {"asset_class": "receivable", "value_ccy": "1.0100", "fx_rate": "1.00000000"}
    return json.dumps([row | {"value_base": value_base} | extra])


def test_downgrade_and_upgrade() -> None:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    with engine.begin() as conn:
        for date, status in (("2026-01-03", "draft"), ("2026-01-10", "final")):
            snapshot_id = conn.execute(
                text(
                    "INSERT INTO snapshots (date, status, source) VALUES (:d, :s, 'app')"
                    " RETURNING id"
                ),
                {"d": date, "s": status},
            ).scalar_one()
            conn.execute(
                text(
                    "INSERT INTO snapshot_items (snapshot_id, asset_class, ccy, fx_rate,"
                    " value_ccy, value_base, return_pct)"
                    " VALUES (:id, 'receivable', 'RUB', 1.5, 100.0050, 75.00, 50)"
                ),
                {"id": snapshot_id},
            )
            conn.execute(
                text(
                    "INSERT INTO snapshot_revisions (snapshot_id, reason, items_before)"
                    " VALUES (:id, 'typo', CAST(:items AS jsonb))"
                ),
                {"id": snapshot_id, "items": _logged("0.51", return_pct=50)},
            )
    command.downgrade(config, PREVIOUS_HEAD)
    try:
        assert _columns() == set()
        with engine.connect() as conn:
            values = conn.execute(text("SELECT value_base::text FROM snapshot_items")).scalars()
            assert set(values) == {"150.0100"}  # 100.0050 x 1.5 = 150.0075, half up
            logs = dict(
                conn.execute(
                    text(
                        "SELECT s.status::text, r.items_before FROM snapshot_revisions r"
                        " JOIN snapshots s ON s.id = r.snapshot_id"
                    )
                ).all()
            )
    finally:
        command.upgrade(config, "head")
    # The log a discard can still restore is rewritten; the rest is history and stays.
    [open_log] = logs["draft"]
    assert open_log["value_base"] == "1.0100"
    assert "return_pct" not in open_log
    assert logs["final"] == json.loads(_logged("0.51", return_pct=50))
    assert _columns() == {"positions", "snapshot_items"}
    with engine.connect() as conn:
        assert set(conn.execute(text("SELECT return_pct FROM snapshot_items")).scalars()) == {100}
