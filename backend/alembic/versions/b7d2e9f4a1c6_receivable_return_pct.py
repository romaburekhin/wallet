"""Chance of return on receivables

Revision ID: b7d2e9f4a1c6
Revises: a1f6c3d8b5e2

Upgrade: adds return_pct (smallint, default 100) to positions and snapshot_items, with checks
for 0..100 and for "100 unless a receivable".

Downgrade: drops both columns; every share is lost, so receivables count in full again, past
weeks included (net worth and history go up). value_base of rows whose share was below 100 is
recomputed as value_ccy x fx_rate, half-up to the kopeck. The same is done to the revision log
of a week that is reopened right now, so that cancelling the edit restores valid rows; other
logs are history and stay as written.
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "b7d2e9f4a1c6"
down_revision: str | Sequence[str] | None = "a1f6c3d8b5e2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLES = ("positions", "snapshot_items")
_CHECKS = {
    "return_pct_range": "return_pct BETWEEN 0 AND 100",
    "return_pct_only_on_receivables": "asset_class = 'receivable' OR return_pct = 100",
}

# Only the logs a discard can still restore: not cancelled, and their week is a draft.
_RESTORABLE_LOGS = """
UPDATE snapshot_revisions AS r
SET items_before = (
    SELECT coalesce(jsonb_agg(
        CASE WHEN (e.item ->> 'return_pct')::int < 100 THEN
            jsonb_set(
                e.item - 'return_pct',
                '{value_base}',
                to_jsonb(round(
                    (e.item ->> 'value_ccy')::numeric * (e.item ->> 'fx_rate')::numeric, 2
                )::numeric(20, 4)::text)
            )
        ELSE e.item - 'return_pct' END
        ORDER BY e.n
    ), '[]'::jsonb)
    FROM jsonb_array_elements(r.items_before) WITH ORDINALITY AS e(item, n)
)
FROM snapshots AS s
WHERE s.id = r.snapshot_id AND s.status = 'draft' AND r.cancelled_at IS NULL
"""


def upgrade() -> None:
    for table in _TABLES:
        op.add_column(
            table,
            sa.Column(
                "return_pct", sa.SmallInteger(), server_default=sa.text("100"), nullable=False
            ),
        )
        for name, condition in _CHECKS.items():
            op.create_check_constraint(op.f(f"ck_{table}_{name}"), table, condition)


def downgrade() -> None:
    # numeric round() is half away from zero, the app's ROUND_HALF_UP.
    op.execute(
        "UPDATE snapshot_items SET value_base = round(value_ccy * fx_rate, 2)"
        " WHERE return_pct < 100"
    )
    op.execute(sa.text(_RESTORABLE_LOGS))
    for table in _TABLES:
        for name in _CHECKS:
            op.drop_constraint(op.f(f"ck_{table}_{name}"), table, type_="check")
        op.drop_column(table, "return_pct")
