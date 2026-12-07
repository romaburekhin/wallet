"""Drop cash_flows and its enum types (cash flows are no longer tracked)

Revision ID: d5b8e3c1a7f2
Revises: c3f1a7d2e9b4
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "d5b8e3c1a7f2"
down_revision: str | None = "c3f1a7d2e9b4"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CASH_FLOW_TYPE = postgresql.ENUM(
    "contribution", "withdrawal", "income", name="cash_flow_type", create_type=False
)
INCOME_SUBTYPE = postgresql.ENUM(
    "coupon", "dividend", "interest", "other", name="income_subtype", create_type=False
)


def upgrade() -> None:
    op.drop_table("cash_flows")
    bind = op.get_bind()
    INCOME_SUBTYPE.drop(bind, checkfirst=False)
    CASH_FLOW_TYPE.drop(bind, checkfirst=False)


def downgrade() -> None:
    bind = op.get_bind()
    CASH_FLOW_TYPE.create(bind, checkfirst=False)
    INCOME_SUBTYPE.create(bind, checkfirst=False)
    op.create_table(
        "cash_flows",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("type", CASH_FLOW_TYPE, nullable=False),
        sa.Column("subtype", INCOME_SUBTYPE, nullable=True),
        sa.Column("amount", sa.Numeric(precision=20, scale=4), nullable=False),
        sa.Column("ccy", sa.CHAR(length=3), nullable=False),
        sa.Column("position_id", sa.BigInteger(), nullable=True),
        sa.Column("comment", sa.String(), nullable=True),
        sa.CheckConstraint(
            "(type = 'income') = (subtype IS NOT NULL)",
            name=op.f("ck_cash_flows_subtype_iff_income"),
        ),
        sa.CheckConstraint("amount > 0", name=op.f("ck_cash_flows_amount_positive")),
        sa.ForeignKeyConstraint(
            ["ccy"], ["currencies.code"], name=op.f("fk_cash_flows_ccy_currencies")
        ),
        sa.ForeignKeyConstraint(
            ["position_id"], ["positions.id"], name=op.f("fk_cash_flows_position_id_positions")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_cash_flows")),
    )
