"""Interest entries migration: facts move into Imported entries, the downgrade sums them back."""

import pytest
from alembic.config import Config
from sqlalchemy import Connection, text

from alembic import command
from app.db import engine
from tests.conftest import BACKEND_DIR

PREVIOUS_HEAD = "f8a2c6d4b1e9"


def _config() -> Config:
    return Config(str(BACKEND_DIR / "alembic.ini"))


def _plan(conn: Connection, year: int) -> None:
    conn.execute(
        text(
            "INSERT INTO plans (year, start_value, annual_rate, tax_factor, monthly_contribution)"
            " VALUES (:y, 1000, 0.15, 1, 10)"
        ),
        {"y": year},
    )


def _plan_month(
    conn: Connection,
    year: int,
    month: int,
    *,
    contribution: str | None = None,
    interest_fact: str | None = None,
    formula: str | None = None,
    portfolio_fact: str | None = None,
) -> None:
    conn.execute(
        text(
            "INSERT INTO plan_months (plan_id, month, contribution, interest_fact,"
            " interest_formula, portfolio_fact)"
            " SELECT id, :m, :c, :i, :f, :p FROM plans WHERE year = :y"
        ),
        {
            "y": year,
            "m": month,
            "c": contribution,
            "i": interest_fact,
            "f": formula,
            "p": portfolio_fact,
        },
    )


def _entries(conn: Connection) -> list[tuple]:
    return [
        tuple(row)
        for row in conn.execute(
            text(
                "SELECT e.date::text, c.name, e.amount::text, e.ccy, e.rate::text, e.note"
                " FROM interest_entries e JOIN income_categories c ON c.id = e.category_id"
                " ORDER BY e.date, e.id"
            )
        )
    ]


def test_upgrade_moves_facts_to_imported_entries() -> None:
    config = _config()
    command.downgrade(config, PREVIOUS_HEAD)
    try:
        with engine.begin() as conn:
            _plan(conn, 2025)
            _plan(conn, 2024)
            _plan_month(conn, 2025, 3, interest_fact="120.5000", formula="=100+20.5")
            _plan_month(conn, 2025, 7, interest_fact="0")
            _plan_month(conn, 2025, 9, contribution="55")
            _plan_month(conn, 2025, 10, contribution="5", interest_fact="9", portfolio_fact="7")
            _plan_month(conn, 2024, 2, interest_fact="1.5")  # a leap February: last day is 29
        command.upgrade(config, "head")
        with engine.connect() as conn:
            entries = _entries(conn)
            months = conn.execute(
                text(
                    "SELECT p.year, m.month, m.contribution::text, m.portfolio_fact::text"
                    " FROM plan_months m JOIN plans p ON p.id = m.plan_id ORDER BY 1, 2"
                )
            ).all()
            columns = conn.execute(
                text(
                    "SELECT column_name FROM information_schema.columns"
                    " WHERE table_name = 'plan_months' AND column_name LIKE 'interest%'"
                )
            ).all()
    finally:
        command.upgrade(config, "head")
    assert entries == [
        ("2024-02-29", "Imported", "1.5000", "RUB", None, None),
        ("2025-03-31", "Imported", "120.5000", "RUB", None, "=100+20.5"),
        ("2025-07-31", "Imported", "0.0000", "RUB", None, None),
        ("2025-10-31", "Imported", "9.0000", "RUB", None, None),
    ]
    # Months 2024-02, 2025-03 and 2025-07 held only the fact: their rows are gone.
    assert [tuple(row) for row in months] == [
        (2025, 9, "55.0000", None),
        (2025, 10, "5.0000", "7.0000"),
    ]
    assert columns == []


def test_upgrade_seeds_categories() -> None:
    with engine.connect() as conn:
        rows = conn.execute(
            text("SELECT name, default_ccy FROM income_categories ORDER BY id")
        ).all()
    assert [tuple(row) for row in rows] == [
        ("Coupons", "RUB"),
        ("Dividends", "RUB"),
        ("CNY deposit", "CNY"),
        ("RUB deposit", "RUB"),
        ("Imported", "RUB"),
    ]


def test_upgrade_refuses_a_formula_without_a_fact() -> None:
    config = _config()
    command.downgrade(config, PREVIOUS_HEAD)
    try:
        with engine.begin() as conn:
            _plan(conn, 2025)
            _plan_month(conn, 2025, 3, contribution="5", formula="=1+2")
        with pytest.raises(Exception, match="interest_formula"):
            command.upgrade(config, "head")
    finally:
        with engine.begin() as conn:
            conn.execute(text("UPDATE plan_months SET interest_formula = NULL"))
        command.upgrade(config, "head")


def test_downgrade_restores_month_sums() -> None:
    config = _config()
    try:
        with engine.begin() as conn:
            _plan(conn, 2025)
            conn.execute(  # a month row that exists: it gets the fact added
                text(
                    "INSERT INTO plan_months (plan_id, month, contribution)"
                    " SELECT id, 3, 5 FROM plans WHERE year = 2025"
                )
            )
            conn.execute(
                text(
                    "INSERT INTO interest_entries (date, category_id, amount, ccy, rate)"
                    " SELECT d, c.id, a, ccy, r FROM income_categories c, (VALUES"
                    "  ('2025-03-05'::date, 50::numeric, 'RUB', NULL::numeric),"
                    "  ('2025-03-20'::date, 10::numeric, 'CNY', 11.5::numeric),"
                    "  ('2025-05-01'::date, 7::numeric, 'RUB', NULL::numeric),"
                    "  ('2025-05-02'::date, -7::numeric, 'RUB', NULL::numeric),"
                    "  ('2025-08-01'::date, 1::numeric, 'CNY', 0.00005::numeric),"
                    "  ('2023-05-02'::date, 9::numeric, 'RUB', NULL::numeric)"
                    " ) AS v(d, a, ccy, r) WHERE c.name = 'Coupons'"
                )
            )
        command.downgrade(config, PREVIOUS_HEAD)
        with engine.connect() as conn:
            rows = conn.execute(
                text(
                    "SELECT month, contribution::text, interest_fact::text, interest_formula"
                    " FROM plan_months ORDER BY month"
                )
            ).all()
            tables = conn.execute(
                text("SELECT to_regclass('public.interest_entries')::text")
            ).scalar_one()
    finally:
        command.upgrade(config, "head")
    # May nets to zero but still gets a row; 2023 has no plan, so its entry cannot be kept.
    assert [tuple(row) for row in rows] == [
        (3, "5.0000", "165.0000", None),
        (5, None, "0.0000", None),
        (8, None, "0.0001", None),  # 0.00005 rounds half up, not to even
    ]
    assert tables is None
