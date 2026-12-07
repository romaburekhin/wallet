"""Plan months keep the formula the interest fact was typed as

Revision ID: e7a4c9b2d1f6
Revises: a4c7e1f9b2d6
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "e7a4c9b2d1f6"
down_revision: str | None = "a4c7e1f9b2d6"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("plan_months", sa.Column("interest_formula", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("plan_months", "interest_formula")
