"""Plans and plan_months (phase 4, plan vs actual)

Revision ID: 1e1fc000bbcf
Revises: d5b8e3c1a7f2
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "1e1fc000bbcf"
down_revision: str | None = "d5b8e3c1a7f2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "plans",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("year", sa.Integer(), nullable=False),
        sa.Column("start_value", sa.Numeric(precision=20, scale=4), nullable=False),
        sa.Column("annual_rate", sa.Numeric(precision=8, scale=6), nullable=False),
        sa.Column("tax_factor", sa.Numeric(precision=8, scale=6), nullable=False),
        sa.Column("monthly_contribution", sa.Numeric(precision=20, scale=4), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_plans")),
        sa.UniqueConstraint("year", name=op.f("uq_plans_year")),
    )
    op.create_table(
        "plan_months",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("plan_id", sa.BigInteger(), nullable=False),
        sa.Column("month", sa.Integer(), nullable=False),
        sa.Column("contribution", sa.Numeric(precision=20, scale=4), nullable=True),
        sa.Column("interest_fact", sa.Numeric(precision=20, scale=4), nullable=True),
        sa.Column("portfolio_fact", sa.Numeric(precision=20, scale=4), nullable=True),
        sa.CheckConstraint("month BETWEEN 1 AND 12", name=op.f("ck_plan_months_month_range")),
        sa.ForeignKeyConstraint(
            ["plan_id"], ["plans.id"], name=op.f("fk_plan_months_plan_id_plans"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_plan_months")),
        sa.UniqueConstraint("plan_id", "month", name="uq_plan_months_plan_month"),
    )


def downgrade() -> None:
    op.drop_table("plan_months")
    op.drop_table("plans")
