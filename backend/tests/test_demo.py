"""Demo data: the generator, seeding rules and the command line."""

import datetime as dt
import itertools
import threading
import time
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session

from app import demo as demo_cli
from app.db import SessionLocal, engine
from app.main import app
from app.services import app_state, demo
from app.services.app_state import WIPED_TABLES
from tests.conftest import DATA_TABLES, FakePriceProvider

client = TestClient(app)

TODAY = dt.date(2026, 12, 9)  # a Wednesday; the last Saturday is 2026-12-05
SHAPE_CLASSES = {
    "bank_cash",
    "cash",
    "deposit",
    "receivable",
    "liability",
    "share",
    "bond",
    "fund",
    "crypto",
}


def _set_mode(mode: str) -> None:
    with engine.begin() as conn:
        conn.execute(text("UPDATE app_state SET data_mode = :mode"), {"mode": mode})


def _count(table: str) -> int:
    with engine.connect() as conn:
        return conn.execute(text(f"SELECT count(*) FROM {table}")).scalar_one()


def _seed(session: Session, today: dt.date = TODAY) -> bool:
    _set_mode("fresh")
    seeded = demo.seed_if_fresh(session, today)
    session.commit()
    return seeded


def _get(path: str) -> dict | list:
    response = client.get(path)
    assert response.status_code == 200, f"{path}: {response.text}"
    return response.json()


def _mode() -> str:
    return _get("/api/app-state")["data_mode"]


def test_last_saturday() -> None:
    assert demo.last_saturday(dt.date(2026, 12, 12)) == dt.date(2026, 12, 12)  # a Saturday
    assert demo.last_saturday(dt.date(2026, 12, 13)) == dt.date(2026, 12, 12)  # a Sunday
    assert demo.last_saturday(dt.date(2026, 12, 11)) == dt.date(2026, 12, 5)  # a Friday
    assert demo.last_saturday(dt.date(2027, 1, 1)) == dt.date(2026, 12, 26)


def test_seed_if_fresh_seeds_empty_fresh(session: Session) -> None:
    started = time.monotonic()
    assert _seed(session) is True
    assert time.monotonic() - started < 10
    state = _get("/api/app-state")
    assert state["data_mode"] == "demo"
    assert state["demo_seeded_at"] is not None


def test_seed_if_fresh_skips_own(session: Session) -> None:
    _set_mode("own")
    assert demo.seed_if_fresh(session, TODAY) is False
    session.commit()
    assert _mode() == "own"
    for table in ("snapshots", "positions", "instruments", "fx_rates", "plans", "interest_entries"):
        assert _count(table) == 0
    assert _count("income_categories") == 5


# One row in each data table (with what it needs), applied in order.
_ROWS: dict[str, list[str]] = {
    "positions": [
        "INSERT INTO positions (name, asset_class, ccy) VALUES ('P', 'bank_cash', 'RUB')"
    ],
    "instruments": [
        "INSERT INTO instruments (asset_class, ticker, name, ccy) VALUES ('share', 'T', 'N', 'RUB')"
    ],
    "instrument_prices": [
        "INSERT INTO instruments (asset_class, ticker, name, ccy)"
        " VALUES ('share', 'T', 'N', 'RUB')",
        "INSERT INTO instrument_prices (instrument_id, date, source, price, ccy, price_date)"
        " SELECT id, '2026-01-03', 'manual', 1, 'RUB', '2026-01-02' FROM instruments",
    ],
    "fx_rates": [
        "INSERT INTO fx_rates (date, ccy, rate_to_base, source)"
        " VALUES ('2026-01-03', 'USD', 90, 'manual')"
    ],
    "snapshots": [
        "INSERT INTO snapshots (date, status, source)"
        " VALUES ('2026-01-03', 'final', 'legacy_import')"
    ],
    "snapshot_items": [
        "INSERT INTO snapshots (date, status, source)"
        " VALUES ('2026-01-03', 'final', 'legacy_import')",
        "INSERT INTO snapshot_items (snapshot_id, asset_class, ccy, fx_rate, value_ccy, value_base)"
        " SELECT id, 'cash', 'RUB', 1, 1, 1 FROM snapshots",
    ],
    "snapshot_revisions": [
        "INSERT INTO snapshots (date, status, source) VALUES ('2026-01-03', 'final', 'app')",
        "INSERT INTO snapshot_revisions (snapshot_id, reason, items_before)"
        " SELECT id, 'typo', '[]' FROM snapshots",
    ],
    "plans": [
        "INSERT INTO plans (year, start_value, annual_rate, tax_factor, monthly_contribution)"
        " VALUES (2026, 1, 0.1, 1, 1)"
    ],
    "plan_months": [
        "INSERT INTO plans (year, start_value, annual_rate, tax_factor, monthly_contribution)"
        " VALUES (2026, 1, 0.1, 1, 1)",
        "INSERT INTO plan_months (plan_id, month, contribution) SELECT id, 1, 5 FROM plans",
    ],
    "interest_entries": [
        "INSERT INTO interest_entries (date, category_id, amount, ccy)"
        " SELECT '2026-01-03', id, 5, 'RUB' FROM income_categories WHERE name = 'Coupons'"
    ],
    "income_categories": [
        "INSERT INTO income_categories (name, default_ccy) VALUES ('Rent', 'RUB')"
    ],
}


def test_row_samples_cover_every_data_table() -> None:
    assert set(_ROWS) == set(WIPED_TABLES)


@pytest.mark.parametrize("table", sorted(_ROWS))
def test_seed_if_fresh_skips_a_fresh_database_with_data(session: Session, table: str) -> None:
    _set_mode("fresh")
    with engine.begin() as conn:
        for statement in _ROWS[table]:
            conn.execute(text(statement))
    before = {name: _count(name) for name in WIPED_TABLES}
    assert demo.seed_if_fresh(session, TODAY) is False
    session.commit()
    assert _mode() == "own"  # never seeded later either
    assert {name: _count(name) for name in WIPED_TABLES} == before
    assert demo.seed_if_fresh(session, TODAY) is False  # and a second start does nothing


def test_seed_if_fresh_skips_nonempty_fresh(session: Session) -> None:
    _set_mode("fresh")
    session.execute(
        text("INSERT INTO positions (name, asset_class, ccy) VALUES ('Cash', 'bank_cash', 'RUB')")
    )
    session.commit()
    assert demo.seed_if_fresh(session, TODAY) is False
    session.commit()
    assert _mode() == "own"
    assert _count("positions") == 1 and _count("snapshots") == 0 and _count("fx_rates") == 0


def test_seed_demo_refuses_a_database_in_use(session: Session) -> None:
    _set_mode("own")
    with pytest.raises(Exception, match="not seeded"):
        demo.seed_demo(session, TODAY)
    session.rollback()
    assert _count("positions") == 0


def test_no_reseed_after_removal(session: Session) -> None:
    assert _seed(session) is True
    app_state.remove_demo(session)
    session.commit()
    assert _mode() == "own"
    assert demo.seed_if_fresh(session, TODAY) is False
    session.commit()
    for table in ("snapshots", "positions", "instruments", "fx_rates", "plans", "interest_entries"):
        assert _count(table) == 0


def _fingerprint() -> dict:
    return {
        "snapshots": _get("/api/snapshots"),
        "by_asset_class": _get("/api/history/by-asset-class"),
    }


def test_deterministic(session: Session) -> None:
    assert _seed(session) is True
    first = _fingerprint()
    with engine.begin() as conn:  # a clean database again, identities included
        conn.execute(text(f"TRUNCATE {DATA_TABLES} RESTART IDENTITY CASCADE"))
    assert _seed(session) is True
    second = _fingerprint()
    assert first["snapshots"] and first["by_asset_class"]
    assert first == second


def test_seed_shape(session: Session) -> None:
    assert _seed(session) is True
    draft_date = demo.last_saturday(TODAY)

    snapshots = _get("/api/snapshots")  # newest first
    assert snapshots[0]["status"] == "draft" and snapshots[0]["date"] == draft_date.isoformat()
    finals = snapshots[1:]
    assert all(s["status"] == "final" for s in finals)
    dates = [dt.date.fromisoformat(s["date"]) for s in finals]
    assert all((a - b).days == 7 for a, b in itertools.pairwise(dates))  # weekly
    assert dates[0] == draft_date - dt.timedelta(weeks=1)
    assert 700 <= (dates[0] - dates[-1]).days <= 760  # about two years of history

    details = [_get(f"/api/snapshots/{s['id']}") for s in finals]
    with_positions = [d for d in details if all(i["position_id"] is not None for i in d["items"])]
    per_class = [d for d in details if all(i["position_id"] is None for i in d["items"])]
    assert len(with_positions) + len(per_class) == len(details)  # no mixed week
    assert 8 <= len(with_positions) <= 10
    assert [d["id"] for d in details[: len(with_positions)]] == [d["id"] for d in with_positions]

    currencies: set[str] = set()
    for detail in details:
        used = {item["ccy"] for item in detail["items"]}
        currencies |= used
        rates = {r["ccy"] for r in _get(f"/api/fx-rates?date={detail['date']}")}
        assert used - {"RUB"} <= rates
        assert not detail["issues"] or {i["code"] for i in detail["issues"]} == {"large_change"}
    draft = _get(f"/api/snapshots/{snapshots[0]['id']}")
    currencies |= {item["ccy"] for item in draft["items"]}
    assert currencies <= {"RUB", "USD", "EUR", "CNY", "GBP"}

    positions = _get("/api/positions?include_archived=true")
    assert 12 <= len(positions) <= 18
    assert {p["asset_class"] for p in positions} == SHAPE_CLASSES
    assert any(not p["is_active"] for p in positions)
    assert all(p["ccy"] in {"RUB", "USD", "EUR", "CNY", "GBP"} for p in positions)
    flagged = {p["asset_class"] for p in positions if p["in_invest_portfolio"]}
    assert flagged <= {"deposit", "bond", "share", "fund"} and flagged
    for detail in [*details, draft]:
        for item in detail["items"]:
            if item["in_invest_portfolio"]:
                assert item["asset_class"] in {"deposit", "bond", "share", "fund"}
    instruments = _get("/api/instruments")
    assert instruments and all(i["price_source"] == "manual" for i in instruments)

    plan = _get(f"/api/plans/{TODAY.year}/plan-vs-actual")
    assert plan["plan"]["year"] == TODAY.year and len(plan["months"]) == 12

    summary = _get(f"/api/plans/{TODAY.year}/interest-summary")
    assert len(summary["rows"]) >= 3
    assert sum(1 for total in summary["month_totals"] if total is not None) >= 4

    latest = Decimal(finals[0]["totals"]["net_worth_base"])
    assert Decimal(3_000_000) <= latest <= Decimal(9_000_000)

    # The invest portfolio is a part of net worth: it stays clearly below it in every week that
    # has per-position rows (the older per-class weeks carry no invest flag).
    position_weeks = [d for d in details if any(i["in_invest_portfolio"] for i in d["items"])]
    assert position_weeks
    for detail in position_weeks:
        net_worth = sum(Decimal(item["value_base"]) for item in detail["items"])
        invest = sum(
            Decimal(item["value_base"]) for item in detail["items"] if item["in_invest_portfolio"]
        )
        assert invest < net_worth * Decimal("0.9"), detail["date"]


def test_endpoints_clean_on_demo(session: Session) -> None:
    assert _seed(session) is True
    snapshots = _get("/api/snapshots")
    draft = _get(f"/api/snapshots/{snapshots[0]['id']}")
    assert draft["status"] == "draft" and draft["items"]
    for path in (
        "/api/history/by-asset-class",
        "/api/history/invest-portfolio",
        "/api/history/invest-by-asset",
        f"/api/plans/{TODAY.year}/plan-vs-actual",
        f"/api/plans/{TODAY.year}/interest-summary",
        "/api/income-categories",
        "/api/interest-entries?year=2026",
    ):
        _get(path)
    for snapshot in snapshots[1:]:
        issues = _get(f"/api/snapshots/{snapshot['id']}")["issues"]
        assert {issue["code"] for issue in issues} <= {"large_change"}
    assert len(_get("/api/history/invest-portfolio")) > 10


@pytest.mark.parametrize(
    "today",
    [
        dt.date(2026, 12, 12),  # a Saturday
        dt.date(2026, 12, 13),  # a Sunday
        dt.date(2027, 1, 1),  # the last Saturday is in the previous year
        dt.date(2027, 1, 3),  # a Sunday in the plan year's first week
    ],
)
def test_seed_dates_on_boundaries(session: Session, today: dt.date) -> None:
    assert _seed(session, today) is True
    snapshots = _get("/api/snapshots")
    assert snapshots[0]["status"] == "draft"
    assert snapshots[0]["date"] == demo.last_saturday(today).isoformat()
    plan = _get(f"/api/plans/{today.year}/plan-vs-actual")
    assert plan["plan"]["year"] == today.year and len(plan["months"]) == 12
    assert Decimal(plan["plan"]["start_value"]) > 1_000_000  # the portfolio at the year's start
    _get(f"/api/plans/{today.year}/interest-summary")
    _get("/api/history/invest-portfolio")
    assert _get(f"/api/snapshots/{snapshots[0]['id']}")["items"]


def test_refresh_prices_fetches_nothing(
    session: Session, price_providers: dict[str, FakePriceProvider]
) -> None:
    assert _seed(session) is True
    draft_id = _get("/api/snapshots")[0]["id"]
    response = client.post(f"/api/snapshots/{draft_id}/prices/refresh")
    assert response.status_code == 200, response.text
    assert {row["status"] for row in response.json()["rows"]} == {"no_source"}
    assert all(provider.calls == [] for provider in price_providers.values())


def test_cli_respects_autoseed_off(monkeypatch: pytest.MonkeyPatch, capsys) -> None:
    _set_mode("fresh")
    monkeypatch.setenv("WALLET_DEMO_AUTOSEED", "0")
    assert demo_cli.main(["seed-if-fresh"]) == 0
    assert "not seeded" in capsys.readouterr().out
    assert _mode() == "fresh" and _count("positions") == 0 and _count("snapshots") == 0


def test_cli_seeds_and_then_reports_the_mode(monkeypatch: pytest.MonkeyPatch, capsys) -> None:
    _set_mode("fresh")
    monkeypatch.delenv("WALLET_DEMO_AUTOSEED", raising=False)
    assert demo_cli.main(["seed-if-fresh"]) == 0
    assert capsys.readouterr().out.strip() == "Demo data seeded."
    assert _mode() == "demo"
    assert demo_cli.main(["seed-if-fresh"]) == 0
    assert capsys.readouterr().out.strip() == "Demo data not seeded: database is demo."
    _set_mode("own")
    assert demo_cli.main(["seed-if-fresh"]) == 0
    assert capsys.readouterr().out.strip() == "Demo data not seeded: database is own."


def test_failed_seeding_leaves_the_database_fresh(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def boom(*args: object, **kwargs: object) -> None:
        raise RuntimeError("late step failed")

    _set_mode("fresh")
    monkeypatch.delenv("WALLET_DEMO_AUTOSEED", raising=False)
    monkeypatch.setattr(demo, "_write_interest", boom)
    assert demo_cli.main(["seed-if-fresh"]) == 0
    captured = capsys.readouterr()
    assert "Demo data not seeded: an error occurred" in captured.out
    assert "late step failed" in captured.err
    assert _mode() == "fresh"
    assert {name: _count(name) for name in WIPED_TABLES if name != "income_categories"} == {
        name: 0 for name in WIPED_TABLES if name != "income_categories"
    }
    assert _count("income_categories") == 5


def test_concurrent_seeding_happens_once(session: Session) -> None:
    _set_mode("fresh")
    assert demo.seed_if_fresh(session, TODAY) is True  # session A, not committed yet
    results: list[bool] = []

    def second_start() -> None:
        with SessionLocal() as other:
            results.append(demo.seed_if_fresh(other, TODAY))
            other.commit()

    thread = threading.Thread(target=second_start)
    thread.start()
    thread.join(timeout=1)
    assert thread.is_alive()  # B waits for A's lock instead of seeding on top
    session.commit()
    thread.join(timeout=15)
    assert not thread.is_alive()
    assert results == [False]
    assert _mode() == "demo"
    assert _count("positions") == len(demo._POSITIONS)
    assert _count("snapshots") == demo.FINAL_WEEKS + 1


def test_demo_bonds_have_dates_and_one_shows_an_earlier_put(session: Session) -> None:
    assert _seed(session) is True

    bonds = {i["ticker"]: i for i in _get("/api/instruments?asset_class=bond")}

    assert all(bond["dates_manual"] for bond in bonds.values())
    assert bonds["DGOV38"]["maturity_date"].startswith("2038-")
    assert bonds["DEUR27"]["maturity_date"].startswith("2027-")
    assert bonds["DGOV38"]["put_date"] < bonds["DGOV38"]["maturity_date"]
    assert bonds["DGOV38"]["next_date_kind"] == "put"
    assert bonds["DEUR27"]["next_date_kind"] == "maturity"


@pytest.mark.parametrize("today", [TODAY, dt.date(2031, 7, 1)])
def test_demo_yuan_deposit_matures_in_the_future(session: Session, today: dt.date) -> None:
    assert _seed(session, today) is True
    dates = {p["name"]: p["maturity_date"] for p in _get("/api/positions")}
    matures = dates.pop("Yuan deposit")
    assert dt.date.fromisoformat(matures) > today
    assert set(dates.values()) == {None}  # the savings account is open-ended


def test_demo_loan_counts_at_80_percent_in_every_week(session: Session) -> None:
    assert _seed(session) is True

    shares = {p["name"]: p["return_pct"] for p in _get("/api/positions")}
    assert shares.pop("Loan to Alex") == 80
    assert set(shares.values()) == {100}
    for snapshot in _get("/api/snapshots"):
        for item in _get(f"/api/snapshots/{snapshot['id']}")["items"]:
            expected = 80 if item["asset_class"] == "receivable" else 100
            assert item["return_pct"] == expected, snapshot["date"]
            exact = Decimal(item["value_ccy"]) * Decimal(item["fx_rate"]) * expected / 100
            assert abs(Decimal(item["value_base"]) - exact) <= Decimal("0.005")
