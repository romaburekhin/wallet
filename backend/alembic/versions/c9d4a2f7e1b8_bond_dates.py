"""Bond dates on instruments: maturity, put, call and the manual flag

Revision ID: c9d4a2f7e1b8
Revises: b6e1a8d4c3f7

Upgrade: adds instruments.maturity_date / put_date / call_date (null) and dates_manual (false),
with a check that only bonds carry dates.

Downgrade: drops them; the stored and hand-typed dates are lost.
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "c9d4a2f7e1b8"
down_revision: str | Sequence[str] | None = "b6e1a8d4c3f7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CHECK = "ck_instruments_bond_dates_only_on_bonds"


def upgrade() -> None:
    op.add_column("instruments", sa.Column("maturity_date", sa.Date(), nullable=True))
    op.add_column("instruments", sa.Column("put_date", sa.Date(), nullable=True))
    op.add_column("instruments", sa.Column("call_date", sa.Date(), nullable=True))
    op.add_column(
        "instruments",
        sa.Column("dates_manual", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )
    op.create_check_constraint(
        op.f(_CHECK),
        "instruments",
        "asset_class = 'bond' OR"
        " (maturity_date IS NULL AND put_date IS NULL AND call_date IS NULL)",
    )


def downgrade() -> None:
    op.drop_constraint(op.f(_CHECK), "instruments", type_="check")
    op.drop_column("instruments", "dates_manual")
    op.drop_column("instruments", "call_date")
    op.drop_column("instruments", "put_date")
    op.drop_column("instruments", "maturity_date")
