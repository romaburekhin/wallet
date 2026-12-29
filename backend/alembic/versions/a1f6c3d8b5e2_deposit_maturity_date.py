"""Maturity date on deposit positions

Revision ID: a1f6c3d8b5e2
Revises: c9d4a2f7e1b8

Upgrade: adds positions.maturity_date (null), with a check that only deposits carry one.

Downgrade: drops it; the hand-typed dates are lost.
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "a1f6c3d8b5e2"
down_revision: str | Sequence[str] | None = "c9d4a2f7e1b8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CHECK = "ck_positions_maturity_date_only_on_deposits"


def upgrade() -> None:
    op.add_column("positions", sa.Column("maturity_date", sa.Date(), nullable=True))
    op.create_check_constraint(
        op.f(_CHECK), "positions", "asset_class = 'deposit' OR maturity_date IS NULL"
    )


def downgrade() -> None:
    op.drop_constraint(op.f(_CHECK), "positions", type_="check")
    op.drop_column("positions", "maturity_date")
