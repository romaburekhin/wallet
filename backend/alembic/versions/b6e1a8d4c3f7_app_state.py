"""App state: what the database holds (fresh, demo or own)

Revision ID: b6e1a8d4c3f7
Revises: a9d3f5b7c2e1

Upgrade: creates the single-row app_state table. The row is `own` when any data table already
holds a row (or income_categories holds a category beyond the seeded five), so a database in use
can never be seeded with demo data or wiped by the demo removal; else `fresh`.

Downgrade: drops the table. The mode is lost: the next upgrade derives it again from the data, so
a database that was `demo` comes back as `own` (or `fresh` if it is empty).
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "b6e1a8d4c3f7"
down_revision: str | Sequence[str] | None = "a9d3f5b7c2e1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "app_state",
        sa.Column("id", sa.SmallInteger(), autoincrement=False, nullable=False),
        sa.Column("data_mode", sa.Text(), nullable=False),
        sa.Column("demo_seeded_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("id = 1", name=op.f("ck_app_state_single_row")),
        sa.CheckConstraint(
            "data_mode IN ('fresh', 'demo', 'own')", name=op.f("ck_app_state_data_mode_values")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_app_state")),
    )
    op.execute(
        """
        INSERT INTO app_state (id, data_mode)
        SELECT 1, CASE WHEN
               EXISTS (SELECT 1 FROM snapshots)
            OR EXISTS (SELECT 1 FROM snapshot_items)
            OR EXISTS (SELECT 1 FROM snapshot_revisions)
            OR EXISTS (SELECT 1 FROM positions)
            OR EXISTS (SELECT 1 FROM instruments)
            OR EXISTS (SELECT 1 FROM instrument_prices)
            OR EXISTS (SELECT 1 FROM fx_rates)
            OR EXISTS (SELECT 1 FROM plans)
            OR EXISTS (SELECT 1 FROM plan_months)
            OR EXISTS (SELECT 1 FROM interest_entries)
            OR EXISTS (SELECT 1 FROM income_categories
                       WHERE name NOT IN ('Coupons', 'Dividends', 'CNY deposit',
                                          'RUB deposit', 'Imported'))
            THEN 'own' ELSE 'fresh' END
        """
    )


def downgrade() -> None:
    op.drop_table("app_state")
