"""Auto prices (phase 5): price origin per check-in row, quote cache, yahoo price source

Revision ID: f8a2c6d4b1e9
Revises: e7a4c9b2d1f6

Downgrade drops the two snapshot_items columns, the instrument_prices table and the
price_origin type. It leaves the 'yahoo' value in price_source: Postgres cannot drop an enum
value, and an unused value is harmless (the upgrade adds it with IF NOT EXISTS).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "f8a2c6d4b1e9"
down_revision: str | Sequence[str] | None = "e7a4c9b2d1f6"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PRICE_ORIGINS = ("carried", "manual", "moex", "coingecko", "yahoo", "face_value")


def upgrade() -> None:
    # A new enum value cannot be added inside the migration transaction on every Postgres version.
    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE price_source ADD VALUE IF NOT EXISTS 'yahoo'")

    price_origin = postgresql.ENUM(*PRICE_ORIGINS, name="price_origin")
    price_origin.create(op.get_bind(), checkfirst=True)
    op.add_column(
        "snapshot_items",
        sa.Column(
            "price_origin",
            postgresql.ENUM(*PRICE_ORIGINS, name="price_origin", create_type=False),
            nullable=True,
        ),
    )
    op.add_column("snapshot_items", sa.Column("price_date", sa.Date(), nullable=True))

    op.create_table(
        "instrument_prices",
        sa.Column("id", sa.BigInteger(), sa.Identity(), nullable=False),
        sa.Column("instrument_id", sa.BigInteger(), nullable=False),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column(
            "source",
            postgresql.ENUM(name="price_source", create_type=False),
            nullable=False,
        ),
        sa.Column("price", sa.Numeric(24, 8), nullable=False),
        sa.Column("ccy", sa.CHAR(length=3), nullable=False),
        sa.Column("price_date", sa.Date(), nullable=False),
        sa.Column("face_value", sa.Numeric(20, 4), nullable=True),
        sa.Column("at_face_value", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column(
            "fetched_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["ccy"], ["currencies.code"]),
        sa.ForeignKeyConstraint(["instrument_id"], ["instruments.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("instrument_id", "date", "source", name="uq_instrument_prices_key"),
    )
    op.create_index(
        op.f("ix_instrument_prices_instrument_id"), "instrument_prices", ["instrument_id"]
    )

    # Backfill. Every priced row of a final week, and of a reopened week (a draft that has a
    # revision row: it is a past week being corrected), counts as typed by hand.
    op.execute(
        """
        UPDATE snapshot_items
        SET price_origin = 'manual'
        WHERE position_id IS NOT NULL AND price IS NOT NULL
          AND asset_class IN ('share', 'bond', 'fund', 'crypto')
        """
    )
    # Rows of an open check-in draft: carried when the price equals the previous final week's price
    # for the position, or is 0 (a placeholder); everything else was typed.
    op.execute(
        """
        UPDATE snapshot_items AS si
        SET price_origin = 'carried'
        FROM snapshots AS s
        WHERE s.id = si.snapshot_id
          AND s.status = 'draft'
          AND NOT EXISTS (SELECT 1 FROM snapshot_revisions r WHERE r.snapshot_id = s.id)
          AND si.price_origin = 'manual'
          AND (
            EXISTS (
              SELECT 1
              FROM snapshot_items prev
              WHERE prev.position_id = si.position_id
                AND prev.price = si.price
                AND prev.snapshot_id = (
                  SELECT p.id FROM snapshots p
                  WHERE p.status = 'final' AND p.date < s.date
                  ORDER BY p.date DESC LIMIT 1
                )
            )
            OR si.price = 0
          )
        """
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_instrument_prices_instrument_id"), table_name="instrument_prices")
    op.drop_table("instrument_prices")
    op.drop_column("snapshot_items", "price_date")
    op.drop_column("snapshot_items", "price_origin")
    postgresql.ENUM(name="price_origin").drop(op.get_bind(), checkfirst=True)
