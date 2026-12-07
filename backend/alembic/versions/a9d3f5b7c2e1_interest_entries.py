"""Interest received as entries by category

Revision ID: a9d3f5b7c2e1
Revises: f8a2c6d4b1e9

Upgrade: creates income_categories (seeded) and interest_entries, turns every
plan_months.interest_fact (0 included) into one "Imported" entry dated the month's last day (the
old formula becomes its note), drops the two columns and deletes the plan_months rows that are
left with no input.

Downgrade: recreates the columns and writes each month's sum of rounded entry values back into
plan_months.interest_fact (a row is created where the month has none). Formulas and categories
are lost, and so are entries dated in a year that has no plan (there is no row to hold them).
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "a9d3f5b7c2e1"
down_revision: str | Sequence[str] | None = "f8a2c6d4b1e9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SEEDED_CATEGORIES = (
    ("Coupons", "RUB"),
    ("Dividends", "RUB"),
    ("CNY deposit", "CNY"),
    ("RUB deposit", "RUB"),
    ("Imported", "RUB"),
)


def upgrade() -> None:
    op.create_table(
        "income_categories",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("default_ccy", sa.CHAR(length=3), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["default_ccy"],
            ["currencies.code"],
            name=op.f("fk_income_categories_default_ccy_currencies"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_income_categories")),
    )
    op.create_index(
        "uq_income_categories_name_lower",
        "income_categories",
        [sa.text("lower(name)")],
        unique=True,
    )
    op.create_table(
        "interest_entries",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("category_id", sa.BigInteger(), nullable=False),
        sa.Column("amount", sa.Numeric(precision=20, scale=4), nullable=False),
        sa.Column("ccy", sa.CHAR(length=3), nullable=False),
        sa.Column("rate", sa.Numeric(precision=20, scale=8), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "rate IS NULL OR rate > 0", name=op.f("ck_interest_entries_rate_positive")
        ),
        sa.ForeignKeyConstraint(
            ["category_id"],
            ["income_categories.id"],
            name=op.f("fk_interest_entries_category_id_income_categories"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["ccy"], ["currencies.code"], name=op.f("fk_interest_entries_ccy_currencies")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_interest_entries")),
    )
    op.create_index("ix_interest_entries_date", "interest_entries", ["date"])

    conn = op.get_bind()
    if conn.execute(sa.text("SELECT 1 FROM currencies WHERE is_base")).first() is None:
        raise RuntimeError("No base currency is configured: cannot import interest facts")
    lost = conn.execute(
        sa.text(
            "SELECT count(*) FROM plan_months"
            " WHERE interest_formula IS NOT NULL AND interest_fact IS NULL"
        )
    ).scalar_one()
    if lost:
        raise RuntimeError(
            f"{lost} plan_months row(s) have an interest_formula but no interest_fact "
            "(interest_formula); fix them before migrating, a formula must not be dropped silently"
        )

    for name, ccy in SEEDED_CATEGORIES:
        op.execute(
            sa.text(
                "INSERT INTO income_categories (name, default_ccy) VALUES (:name, :ccy)"
            ).bindparams(name=name, ccy=ccy)
        )

    # Imported entries are in the base currency, so they carry no rate.
    op.execute(
        """
        INSERT INTO interest_entries (date, category_id, amount, ccy, rate, note)
        SELECT (make_date(p.year, m.month, 1) + INTERVAL '1 month' - INTERVAL '1 day')::date,
               (SELECT id FROM income_categories WHERE name = 'Imported'),
               m.interest_fact, (SELECT code FROM currencies WHERE is_base), NULL,
               m.interest_formula
        FROM plan_months m JOIN plans p ON p.id = m.plan_id
        WHERE m.interest_fact IS NOT NULL
        ORDER BY p.year, m.month
        """
    )
    op.drop_column("plan_months", "interest_formula")
    op.drop_column("plan_months", "interest_fact")
    op.execute("DELETE FROM plan_months WHERE contribution IS NULL AND portfolio_fact IS NULL")


def downgrade() -> None:
    op.add_column(
        "plan_months",
        sa.Column("interest_fact", sa.Numeric(precision=20, scale=4), nullable=True),
    )
    op.add_column("plan_months", sa.Column("interest_formula", sa.Text(), nullable=True))
    # Sum of per-entry rounded values (half up, like the app), for months of years with a plan.
    op.execute(
        """
        INSERT INTO plan_months (plan_id, month, interest_fact)
        SELECT p.id, sums.month, sums.total
        FROM (
            SELECT EXTRACT(YEAR FROM date)::int AS year, EXTRACT(MONTH FROM date)::int AS month,
                   SUM(ROUND(amount * COALESCE(rate, 1), 4)) AS total
            FROM interest_entries
            GROUP BY 1, 2
        ) AS sums
        JOIN plans p ON p.year = sums.year
        ON CONFLICT (plan_id, month) DO UPDATE SET interest_fact = EXCLUDED.interest_fact
        """
    )
    op.drop_index("ix_interest_entries_date", table_name="interest_entries")
    op.drop_table("interest_entries")
    op.drop_index("uq_income_categories_name_lower", table_name="income_categories")
    op.drop_table("income_categories")
