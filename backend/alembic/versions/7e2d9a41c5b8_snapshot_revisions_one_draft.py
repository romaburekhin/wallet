"""snapshot revisions and the one-draft rule

Phase 2: `snapshot_revisions` (log of reopened final snapshots) and a partial unique index
that allows at most one draft snapshot.

Revision ID: 7e2d9a41c5b8
Revises: b443469f7ca0
Create Date: 2026-11-14 18:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "7e2d9a41c5b8"
down_revision: str | Sequence[str] | None = "b443469f7ca0"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "snapshot_revisions",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("snapshot_id", sa.BigInteger(), nullable=False),
        sa.Column(
            "reopened_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("reason", sa.String(), nullable=False),
        sa.Column("finalized_at_before", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("items_before", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.ForeignKeyConstraint(
            ["snapshot_id"],
            ["snapshots.id"],
            name=op.f("fk_snapshot_revisions_snapshot_id_snapshots"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_snapshot_revisions")),
    )
    op.create_index(
        "uq_snapshots_one_draft",
        "snapshots",
        ["status"],
        unique=True,
        postgresql_where=sa.text("status = 'draft'"),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(
        "uq_snapshots_one_draft",
        table_name="snapshots",
        postgresql_where=sa.text("status = 'draft'"),
    )
    op.drop_table("snapshot_revisions")
