"""initial schema

Phase 1 tables: currencies, instruments, positions, snapshots, snapshot_items, fx_rates,
cash_flows. Seeds the 8 supported currencies (RUB is the base).

Hand-edited after autogenerate: Postgres enums are created once up front and shared by
several tables (`create_type=False`), and the currency seed was added.

Revision ID: b443469f7ca0
Revises:
Create Date: 2026-11-14 15:53:27.343816

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b443469f7ca0"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ASSET_CLASS = postgresql.ENUM(
    "bank_cash",
    "cash",
    "deposit",
    "receivable",
    "liability",
    "share",
    "bond",
    "fund",
    "crypto",
    name="asset_class",
    create_type=False,
)
PRICE_SOURCE = postgresql.ENUM(
    "moex", "coingecko", "manual", name="price_source", create_type=False
)
FX_SOURCE = postgresql.ENUM("cbr", "manual", "legacy_import", name="fx_source", create_type=False)
SNAPSHOT_STATUS = postgresql.ENUM("draft", "final", name="snapshot_status", create_type=False)
SNAPSHOT_SOURCE = postgresql.ENUM("app", "legacy_import", name="snapshot_source", create_type=False)
CASH_FLOW_TYPE = postgresql.ENUM(
    "contribution", "withdrawal", "income", name="cash_flow_type", create_type=False
)
INCOME_SUBTYPE = postgresql.ENUM(
    "coupon", "dividend", "interest", "other", name="income_subtype", create_type=False
)
ALL_ENUMS = (
    ASSET_CLASS,
    PRICE_SOURCE,
    FX_SOURCE,
    SNAPSHOT_STATUS,
    SNAPSHOT_SOURCE,
    CASH_FLOW_TYPE,
    INCOME_SUBTYPE,
)

CURRENCY_SEED = [
    ("RUB", "Russian ruble", True),
    ("USD", "US dollar", False),
    ("EUR", "Euro", False),
    ("CNY", "Chinese yuan", False),
    ("GBP", "Pound sterling", False),
    ("CHF", "Swiss franc", False),
    ("CAD", "Canadian dollar", False),
    ("RSD", "Serbian dinar", False),
]


def upgrade() -> None:
    """Upgrade schema."""
    bind = op.get_bind()
    for enum in ALL_ENUMS:
        enum.create(bind, checkfirst=False)

    op.create_table(
        "currencies",
        sa.Column("code", sa.CHAR(length=3), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("is_base", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.PrimaryKeyConstraint("code", name=op.f("pk_currencies")),
    )
    op.create_index(
        "uq_currencies_is_base",
        "currencies",
        ["is_base"],
        unique=True,
        postgresql_where=sa.text("is_base"),
    )
    op.create_table(
        "snapshots",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("status", SNAPSHOT_STATUS, nullable=False),
        sa.Column("source", SNAPSHOT_SOURCE, nullable=False),
        sa.Column("note", sa.String(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("finalized_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_snapshots")),
        sa.UniqueConstraint("date", name=op.f("uq_snapshots_date")),
    )
    op.create_table(
        "fx_rates",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("ccy", sa.CHAR(length=3), nullable=False),
        sa.Column("rate_to_base", sa.Numeric(precision=20, scale=8), nullable=False),
        sa.Column("source", FX_SOURCE, nullable=False),
        sa.CheckConstraint("rate_to_base > 0", name=op.f("ck_fx_rates_rate_positive")),
        sa.ForeignKeyConstraint(
            ["ccy"], ["currencies.code"], name=op.f("fk_fx_rates_ccy_currencies")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_fx_rates")),
        sa.UniqueConstraint("date", "ccy", name="uq_fx_rates_date_ccy"),
    )
    op.create_table(
        "instruments",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("asset_class", ASSET_CLASS, nullable=False),
        sa.Column("ticker", sa.String(), nullable=False),
        sa.Column("isin", sa.String(), nullable=True),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("ccy", sa.CHAR(length=3), nullable=False),
        sa.Column("face_value", sa.Numeric(precision=20, scale=4), nullable=True),
        sa.Column("price_source", PRICE_SOURCE, server_default=sa.text("'manual'"), nullable=False),
        sa.Column("external_id", sa.String(), nullable=True),
        sa.CheckConstraint(
            "asset_class IN ('share', 'bond', 'fund', 'crypto')",
            name=op.f("ck_instruments_security_asset_class"),
        ),
        sa.ForeignKeyConstraint(
            ["ccy"], ["currencies.code"], name=op.f("fk_instruments_ccy_currencies")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_instruments")),
        sa.UniqueConstraint(
            "price_source", "external_id", name="uq_instruments_price_source_external_id"
        ),
        sa.UniqueConstraint("ticker", "ccy", name="uq_instruments_ticker_ccy"),
    )
    op.create_table(
        "positions",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("asset_class", ASSET_CLASS, nullable=False),
        sa.Column("ccy", sa.CHAR(length=3), nullable=False),
        sa.Column("institution", sa.String(), nullable=True),
        sa.Column("instrument_id", sa.BigInteger(), nullable=True),
        sa.Column("counterparty", sa.String(), nullable=True),
        sa.Column(
            "in_invest_portfolio", sa.Boolean(), server_default=sa.text("false"), nullable=False
        ),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("comment", sa.String(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "(asset_class IN ('share', 'bond', 'fund', 'crypto')) = (instrument_id IS NOT NULL)",
            name=op.f("ck_positions_instrument_iff_security"),
        ),
        sa.ForeignKeyConstraint(
            ["ccy"], ["currencies.code"], name=op.f("fk_positions_ccy_currencies")
        ),
        sa.ForeignKeyConstraint(
            ["instrument_id"],
            ["instruments.id"],
            name=op.f("fk_positions_instrument_id_instruments"),
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_positions")),
        sa.UniqueConstraint(
            "name",
            "institution",
            "ccy",
            name="uq_positions_name_institution_ccy",
            postgresql_nulls_not_distinct=True,
        ),
    )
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
    op.create_table(
        "snapshot_items",
        sa.Column("id", sa.BigInteger(), sa.Identity(always=False), nullable=False),
        sa.Column("snapshot_id", sa.BigInteger(), nullable=False),
        sa.Column("position_id", sa.BigInteger(), nullable=True),
        sa.Column("asset_class", ASSET_CLASS, nullable=False),
        sa.Column("qty", sa.Numeric(precision=24, scale=8), nullable=True),
        sa.Column("price", sa.Numeric(precision=20, scale=4), nullable=True),
        sa.Column("ccy", sa.CHAR(length=3), nullable=False),
        sa.Column("fx_rate", sa.Numeric(precision=20, scale=8), nullable=False),
        sa.Column("value_ccy", sa.Numeric(precision=20, scale=4), nullable=False),
        sa.Column("value_base", sa.Numeric(precision=20, scale=4), nullable=False),
        sa.CheckConstraint(
            "asset_class <> 'liability' OR value_ccy <= 0",
            name=op.f("ck_snapshot_items_liability_not_positive"),
        ),
        sa.CheckConstraint("fx_rate > 0", name=op.f("ck_snapshot_items_fx_rate_positive")),
        sa.ForeignKeyConstraint(
            ["ccy"], ["currencies.code"], name=op.f("fk_snapshot_items_ccy_currencies")
        ),
        sa.ForeignKeyConstraint(
            ["position_id"], ["positions.id"], name=op.f("fk_snapshot_items_position_id_positions")
        ),
        sa.ForeignKeyConstraint(
            ["snapshot_id"],
            ["snapshots.id"],
            name=op.f("fk_snapshot_items_snapshot_id_snapshots"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_snapshot_items")),
        sa.UniqueConstraint(
            "snapshot_id", "position_id", name="uq_snapshot_items_snapshot_position"
        ),
    )

    currencies = sa.table(
        "currencies",
        sa.column("code", sa.CHAR(3)),
        sa.column("name", sa.String()),
        sa.column("is_base", sa.Boolean()),
    )
    op.bulk_insert(
        currencies,
        [{"code": code, "name": name, "is_base": is_base} for code, name, is_base in CURRENCY_SEED],
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table("snapshot_items")
    op.drop_table("cash_flows")
    op.drop_table("positions")
    op.drop_table("instruments")
    op.drop_table("fx_rates")
    op.drop_table("snapshots")
    op.drop_index(
        "uq_currencies_is_base", table_name="currencies", postgresql_where=sa.text("is_base")
    )
    op.drop_table("currencies")
    bind = op.get_bind()
    for enum in reversed(ALL_ENUMS):
        enum.drop(bind, checkfirst=False)
