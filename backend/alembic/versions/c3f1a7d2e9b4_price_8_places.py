"""snapshot_items.price: NUMERIC(24,8) so small-coin crypto prices keep their precision

Revision ID: c3f1a7d2e9b4
Revises: 7e2d9a41c5b8
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "c3f1a7d2e9b4"
down_revision: str | None = "7e2d9a41c5b8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.alter_column(
        "snapshot_items",
        "price",
        type_=sa.Numeric(24, 8),
        existing_type=sa.Numeric(20, 4),
        existing_nullable=True,
    )


def downgrade() -> None:
    # Lossy for prices with more than 4 decimal places.
    op.alter_column(
        "snapshot_items",
        "price",
        type_=sa.Numeric(20, 4),
        existing_type=sa.Numeric(24, 8),
        existing_nullable=True,
    )
