"""snapshot_items.in_invest_portfolio: the investment-portfolio flag frozen per week

Revision ID: a4c7e1f9b2d6
Revises: 1e1fc000bbcf
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "a4c7e1f9b2d6"
down_revision: str | Sequence[str] | None = "1e1fc000bbcf"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "snapshot_items",
        sa.Column(
            "in_invest_portfolio", sa.Boolean(), server_default=sa.text("false"), nullable=False
        ),
    )
    # Rows with a position take the position's current flag; legacy per-class rows stay false.
    op.execute(
        """
        UPDATE snapshot_items AS si
        SET in_invest_portfolio = p.in_invest_portfolio
        FROM positions AS p
        WHERE si.position_id = p.id
        """
    )


def downgrade() -> None:
    op.drop_column("snapshot_items", "in_invest_portfolio")
