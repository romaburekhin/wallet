"""Plan vs actual: planned path (pure), actual values from snapshots, and the API."""

import datetime as dt
from decimal import Decimal
from pathlib import Path

import pytest
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import func, inspect, select
from sqlalchemy.orm import Session

from alembic import command
from app.db import engine
from app.main import app
from app.models import PlanMonth, Position, Snapshot, SnapshotItem
from app.schemas.enums import AssetClass, FactSource, SnapshotSource, SnapshotStatus
from app.schemas.plan import PlanParams
from app.services import plans as svc

D = Decimal
client = TestClient(app)

PARAMS = PlanParams(
    start_value=D("1000000"),
    annual_rate=D("0.12"),
    tax_factor=D("1"),
    monthly_contribution=D("50000"),
)
BODY = {
    "start_value": "1000000.0000",
    "annual_rate": "0.120000",
    "tax_factor": "1.000000",
    "monthly_contribution": "50000.0000",
}


def _entry(date: str, amount: str, *, category: str = "Coupons", ccy: str = "RUB", rate=None):
    """Create an interest entry through the API (made-up numbers only)."""
    categories = client.get("/api/income-categories").json()
    category_id = next(c["id"] for c in categories if c["name"] == category)
    body = {"date": date, "category_id": category_id, "amount": amount, "ccy": ccy, "rate": rate}
    response = client.post("/api/interest-entries", json=body)
    assert response.status_code == 201, response.text
    return response.json()


# --- planned path (pure) ------------------------------------------------------------------


def test_planned_path_follows_the_spreadsheet_formulas() -> None:
    path = svc.planned_path(PARAMS, {1: D("0")})
    jan, feb = path[0], path[1]
    assert jan.start == D("1000000")
    assert jan.contribution == 0 and jan.contribution_overridden
    assert jan.interest == D("10000")  # 1,000,000 * 0.12 / 12
    assert jan.end == D("1010000")
    assert feb.start == jan.end
    assert feb.contribution == D("50000") and not feb.contribution_overridden
    assert feb.interest == D("10100")
    assert feb.end == D("1070100")


def test_planned_path_applies_the_tax_factor_and_keeps_full_precision() -> None:
    params = PARAMS.model_copy(update={"tax_factor": D("0.8"), "annual_rate": D("0.1")})
    path = svc.planned_path(params, {})
    # 1,000,000 * 0.1 / 12 * 0.8 = 6666.666...: kept unrounded in the chain
    assert abs(path[0].interest - D("6666.66666666666666666666666667")) < D("1e-24")
    assert path[0].interest != path[0].interest.quantize(D("0.0001"))
    assert path[1].start == path[0].end


def test_rounding_happens_only_on_output() -> None:
    params = PARAMS.model_copy(update={"annual_rate": D("0.1"), "tax_factor": D("0.8")})
    result = svc.build_plan_vs_actual(2026, params, {}, {}, None)
    exact = svc.planned_path(params, {})
    assert [r.plan_end for r in result.months] == [svc.money(m.end) for m in exact]
    # the total is the rounded exact sum, not the sum of rounded rows
    assert result.total_plan_interest == svc.money(sum(m.interest for m in exact))


# --- actual values (pure) -----------------------------------------------------------------


def _snap(value: str, day: int = 28, month: int = 3) -> svc.SnapshotFact:
    return svc.SnapshotFact(D(value), dt.date(2026, month, day))


def test_manual_fact_wins_over_snapshot_and_has_no_date() -> None:
    inputs = {3: svc.MonthInputs(portfolio_fact=D("2500.5"))}
    result = svc.build_plan_vs_actual(2026, PARAMS, inputs, {3: _snap("9")}, None)
    march = result.months[2]
    assert march.portfolio_fact == D("2500.5")
    assert march.portfolio_fact_source == FactSource.MANUAL
    assert march.fact_date is None


def test_snapshot_fact_carries_source_and_date() -> None:
    result = svc.build_plan_vs_actual(2026, PARAMS, {}, {3: _snap("123456.78")}, None)
    march = result.months[2]
    assert march.portfolio_fact_source == FactSource.SNAPSHOT
    assert march.fact_date == dt.date(2026, 3, 28)
    assert march.portfolio_diff == march.portfolio_fact - march.plan_end


def test_missing_facts_give_null_diffs_and_yield() -> None:
    result = svc.build_plan_vs_actual(2026, PARAMS, {}, {}, None)
    row = result.months[5]
    assert row.portfolio_fact is None and row.portfolio_fact_source is None
    assert row.portfolio_diff is None and row.interest_diff is None
    assert row.annualized_yield is None
    assert result.latest_fact_month is None
    assert result.total_interest_fact == 0


def test_interest_diff_and_totals() -> None:
    inputs = {
        1: svc.MonthInputs(contribution=D("0")),
        3: svc.MonthInputs(interest_fact=D("20000")),
        4: svc.MonthInputs(interest_fact=D("31000.25")),
    }
    result = svc.build_plan_vs_actual(2026, PARAMS, inputs, {}, None)
    assert result.months[2].interest_diff == D("20000") - result.months[2].plan_interest
    assert result.total_interest_fact == D("51000.25")
    assert result.total_contributions == D("550000.0000")
    assert result.months[0].contribution_overridden


def test_annualized_yield_uses_previous_month_fact() -> None:
    inputs = {
        2: svc.MonthInputs(portfolio_fact=D("1200000")),
        3: svc.MonthInputs(interest_fact=D("10000")),
    }
    result = svc.build_plan_vs_actual(2026, PARAMS, inputs, {}, None)
    assert result.months[2].annualized_yield == D("0.100000")  # 10000 / 1200000 * 12


def test_annualized_yield_is_null_without_previous_fact_or_with_zero_divisor() -> None:
    no_previous = svc.build_plan_vs_actual(
        2026, PARAMS, {3: svc.MonthInputs(interest_fact=D("1"))}, {}, None
    )
    assert no_previous.months[2].annualized_yield is None
    zero = svc.build_plan_vs_actual(
        2026,
        PARAMS,
        {2: svc.MonthInputs(portfolio_fact=D("0")), 3: svc.MonthInputs(interest_fact=D("1"))},
        {},
        None,
    )
    assert zero.months[2].annualized_yield is None


def test_january_yield_uses_previous_december() -> None:
    inputs = {1: svc.MonthInputs(interest_fact=D("5000"))}
    december = svc.resolve_fact(None, svc.SnapshotFact(D("1000000"), dt.date(2025, 12, 27)))
    result = svc.build_plan_vs_actual(2026, PARAMS, inputs, {}, december)
    assert result.months[0].annualized_yield == D("0.060000")


def test_latest_fact_month_is_the_last_month_with_a_fact() -> None:
    inputs = {2: svc.MonthInputs(portfolio_fact=D("1"))}
    result = svc.build_plan_vs_actual(2026, PARAMS, inputs, {7: _snap("5", month=7)}, None)
    assert result.latest_fact_month == 7


# --- snapshot facts from the database -----------------------------------------------------


def _position(session: Session, name: str, *, invest: bool) -> Position:
    position = Position(
        name=name, asset_class=AssetClass.BANK_CASH, ccy="RUB", in_invest_portfolio=invest
    )
    session.add(position)
    session.flush()
    return position


def _snapshot(
    session: Session,
    date: dt.date,
    items: list[tuple[Position | None, str]],
    *,
    status: SnapshotStatus = SnapshotStatus.FINAL,
    source: SnapshotSource = SnapshotSource.APP,
) -> Snapshot:
    snapshot = Snapshot(date=date, status=status, source=source)
    session.add(snapshot)
    session.flush()
    for position, value in items:
        session.add(
            SnapshotItem(
                snapshot_id=snapshot.id,
                position_id=None if position is None else position.id,
                asset_class=AssetClass.BANK_CASH,
                ccy="RUB",
                fx_rate=D(1),
                value_ccy=D(value),
                value_base=D(value),
                in_invest_portfolio=position is not None and position.in_invest_portfolio,
            )
        )
    session.flush()
    return snapshot


def _facts(session: Session, year: int = 2026):
    return svc.snapshot_facts_by_month(session, dt.date(year - 1, 12, 1), dt.date(year + 1, 1, 1))


def test_snapshot_fact_sums_only_invest_positions_of_the_last_final_snapshot(
    session: Session,
) -> None:
    invest = _position(session, "Broker", invest=True)
    other = _position(session, "Card", invest=False)
    _snapshot(session, dt.date(2026, 11, 7), [(invest, "1"), (other, "1")])
    _snapshot(session, dt.date(2026, 11, 14), [(invest, "1000.50"), (other, "999")])
    session.commit()
    fact = _facts(session)[(2026, 11)]
    assert fact.value == D("1000.50")
    assert fact.date == dt.date(2026, 11, 14)


def test_drafts_never_count(session: Session) -> None:
    invest = _position(session, "Broker", invest=True)
    _snapshot(session, dt.date(2026, 11, 7), [(invest, "5")])
    _snapshot(session, dt.date(2026, 11, 14), [(invest, "9")], status=SnapshotStatus.DRAFT)
    session.commit()
    assert _facts(session)[(2026, 11)].value == D("5")


def test_a_legacy_per_class_week_gives_no_fact(session: Session) -> None:
    invest = _position(session, "Broker", invest=True)
    _snapshot(session, dt.date(2026, 3, 7), [(invest, "7")])
    # the LAST final snapshot of March is a legacy week: no value, even if an earlier one had
    _snapshot(session, dt.date(2026, 3, 28), [(None, "100")], source=SnapshotSource.LEGACY_IMPORT)
    session.commit()
    assert (2026, 3) not in _facts(session)


def test_invest_value_is_zero_when_no_position_is_flagged(session: Session) -> None:
    other = _position(session, "Card", invest=False)
    _snapshot(session, dt.date(2026, 11, 14), [(other, "10")])
    session.commit()
    assert _facts(session)[(2026, 11)].value == 0


def test_previous_december_is_included_for_january(session: Session) -> None:
    invest = _position(session, "Broker", invest=True)
    _snapshot(session, dt.date(2025, 12, 27), [(invest, "42")])
    session.commit()
    assert _facts(session)[(2025, 12)].value == D("42")


# --- API ----------------------------------------------------------------------------------


def test_put_get_list_and_delete_plan() -> None:
    assert client.get("/api/plans/2026").status_code == 404
    created = client.put("/api/plans/2027", json=BODY)
    assert created.status_code == 200
    assert created.json() == {"year": 2027, **BODY}
    client.put("/api/plans/2026", json=BODY)
    assert [p["year"] for p in client.get("/api/plans").json()] == [2026, 2027]
    assert client.delete("/api/plans/2026").status_code == 204
    assert client.delete("/api/plans/2026").status_code == 404
    assert client.get("/api/plans/2026").status_code == 404


def test_put_plan_replaces_parameters_and_keeps_month_inputs() -> None:
    client.put("/api/plans/2026", json=BODY)
    client.put(
        "/api/plans/2026/months/3",
        json={"contribution": "5.0000", "portfolio_fact": "9.0000"},
    )
    _entry("2026-03-10", "7")
    client.put("/api/plans/2026", json=BODY | {"annual_rate": "0.100000"})
    body = client.get("/api/plans/2026/plan-vs-actual").json()
    assert body["plan"]["annual_rate"] == "0.100000"
    march = body["months"][2]
    assert (march["contribution"], march["interest_fact"], march["portfolio_fact"]) == (
        "5.0000",
        "7.0000",
        "9.0000",
    )


def test_put_plan_rejects_a_rate_the_column_cannot_hold() -> None:
    assert client.put("/api/plans/2026", json=BODY | {"annual_rate": "150"}).status_code == 422


def test_plan_vs_actual_returns_twelve_rows_as_decimal_strings() -> None:
    client.put("/api/plans/2026", json=BODY)
    body = client.get("/api/plans/2026/plan-vs-actual").json()
    assert [m["month"] for m in body["months"]] == list(range(1, 13))
    jan = body["months"][0]
    assert jan["plan_start"] == "1000000.0000"
    assert jan["plan_interest"] == "10000.0000"
    assert jan["plan_end"] == "1060000.0000"
    assert jan["portfolio_fact"] is None and jan["annualized_yield"] is None
    assert body["latest_fact_month"] is None
    assert body["total_contributions"] == "600000.0000"


def test_put_month_replaces_all_inputs_and_recomputes_later_months() -> None:
    client.put("/api/plans/2026", json=BODY)
    _entry("2026-01-15", "9000")
    before = client.get("/api/plans/2026/plan-vs-actual").json()
    response = client.put(
        "/api/plans/2026/months/1",
        json={"contribution": "0", "portfolio_fact": "1000000"},
    )
    assert response.status_code == 200
    body = response.json()
    jan = body["months"][0]
    assert jan["contribution_overridden"] is True
    assert jan["plan_end"] == "1010000.0000"
    assert jan["portfolio_fact_source"] == "manual" and jan["fact_date"] is None
    assert jan["portfolio_diff"] == "-10000.0000"
    assert jan["interest_diff"] == "-1000.0000"
    assert body["latest_fact_month"] == 1
    assert body["months"][1]["plan_start"] == "1010000.0000"
    assert before["months"][1]["plan_start"] == "1060000.0000"

    # null clears the inputs; the month's interest comes from entries and stays
    cleared = client.put("/api/plans/2026/months/1", json={}).json()
    assert cleared == before


def test_put_month_validation_and_404() -> None:
    client.put("/api/plans/2026", json=BODY)
    assert client.put("/api/plans/2026/months/13", json={}).status_code == 422
    assert client.put("/api/plans/1999", json=BODY).status_code == 422
    assert client.put("/api/plans/2030/months/1", json={}).status_code == 404


@pytest.mark.parametrize("path", ["/api/plans/2026", "/api/plans/2026/plan-vs-actual"])
def test_gets_are_404_without_a_plan(path: str) -> None:
    assert client.get(path).status_code == 404


def test_api_uses_snapshots_and_the_previous_years_december(session: Session) -> None:
    invest = _position(session, "Broker", invest=True)
    _snapshot(session, dt.date(2025, 12, 27), [(invest, "1200000")])
    _snapshot(session, dt.date(2026, 1, 31), [(invest, "1300000")])
    session.commit()
    client.put("/api/plans/2026", json=BODY)
    _entry("2026-01-20", "10000")
    body = client.get("/api/plans/2026/plan-vs-actual").json()
    jan = body["months"][0]
    assert jan["portfolio_fact"] == "1300000.0000"
    assert jan["portfolio_fact_source"] == "snapshot"
    assert jan["fact_date"] == "2026-01-31"
    assert jan["annualized_yield"] == "0.100000"  # 10000 / 1200000 * 12
    assert body["latest_fact_month"] == 1


def test_put_month_keeps_the_months_interest_entries() -> None:
    client.put("/api/plans/2026", json=BODY)
    _entry("2026-02-10", "600")
    client.put("/api/plans/2026/months/2", json={"contribution": "10"})
    body = client.put("/api/plans/2026/months/2", json={}).json()
    assert body["months"][1]["interest_fact"] == "600.0000"
    assert "interest_formula" not in body["months"][1]


def test_plans_migration_downgrade_upgrade_round_trip() -> None:
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    command.downgrade(config, "d5b8e3c1a7f2")
    assert not {"plans", "plan_months"} & set(inspect(engine).get_table_names())
    command.upgrade(config, "head")
    assert {"plans", "plan_months"} <= set(inspect(engine).get_table_names())


def test_january_yield_uses_the_previous_plans_manual_december() -> None:
    client.put("/api/plans/2025", json=BODY)
    client.put("/api/plans/2026", json=BODY)
    client.put("/api/plans/2025/months/12", json={"portfolio_fact": "1200000"})
    _entry("2026-01-20", "10000")
    body = client.get("/api/plans/2026/plan-vs-actual").json()
    assert body["months"][0]["annualized_yield"] == "0.100000"  # 10000 / 1200000 * 12


def test_previous_decembers_snapshot_is_not_this_years_month_twelve(session: Session) -> None:
    invest = _position(session, "Broker", invest=True)
    _snapshot(session, dt.date(2025, 12, 27), [(invest, "1200000")])
    session.commit()
    client.put("/api/plans/2026", json=BODY)
    body = client.get("/api/plans/2026/plan-vs-actual").json()
    assert body["months"][11]["portfolio_fact"] is None
    assert body["months"][11]["portfolio_fact_source"] is None
    assert body["latest_fact_month"] is None


def test_delete_plan_cascades_to_its_month_rows(session: Session) -> None:
    client.put("/api/plans/2026", json=BODY)
    client.put("/api/plans/2026/months/2", json={"portfolio_fact": "1"})
    client.put("/api/plans/2026/months/3", json={"contribution": "2"})
    _entry("2026-02-10", "1")
    assert session.scalar(select(func.count()).select_from(PlanMonth)) == 2
    assert client.delete("/api/plans/2026").status_code == 204
    session.expire_all()
    assert session.scalar(select(func.count()).select_from(PlanMonth)) == 0
    # Entries belong to dates, not to the plan: deleting the plan keeps them.
    assert len(client.get("/api/interest-entries", params={"year": 2026}).json()) == 1


def test_a_snapshot_item_without_a_position_voids_the_whole_month(session: Session) -> None:
    invest = _position(session, "Broker", invest=True)
    _snapshot(session, dt.date(2026, 5, 30), [(invest, "5"), (None, "1")])
    session.commit()
    assert (2026, 5) not in _facts(session)


def test_a_yield_that_does_not_fit_a_ratio_is_null() -> None:
    inputs = {
        1: svc.MonthInputs(portfolio_fact=D("0.0001")),
        2: svc.MonthInputs(interest_fact=D("1000000")),
    }
    result = svc.build_plan_vs_actual(2026, PARAMS, inputs, {}, None)
    assert result.months[1].annualized_yield is None


def test_a_difference_that_does_not_fit_money_is_null() -> None:
    inputs = {1: svc.MonthInputs(interest_fact=D("-9999999999999999.9999"))}
    result = svc.build_plan_vs_actual(2026, PARAMS, inputs, {}, None)
    assert result.months[0].interest_diff is None
    assert result.months[0].interest_fact == D("-9999999999999999.9999")


def test_a_plan_too_large_to_represent_is_422_and_put_month_stores_nothing(
    session: Session,
) -> None:
    huge = BODY | {"start_value": "9999999999999999.9999"}
    assert client.put("/api/plans/2026", json=huge).status_code == 200
    assert client.get("/api/plans/2026/plan-vs-actual").status_code == 422
    response = client.put("/api/plans/2026/months/1", json={"contribution": "1"})
    assert response.status_code == 422
    session.expire_all()
    assert session.scalar(select(func.count()).select_from(PlanMonth)) == 0


@pytest.mark.parametrize("field", ["annual_rate", "tax_factor"])
@pytest.mark.parametrize("value", ["1.5", "-0.1"])
def test_rates_outside_zero_to_one_are_rejected(field: str, value: str) -> None:
    assert client.put("/api/plans/2026", json=BODY | {field: value}).status_code == 422


def test_toggling_a_position_after_the_week_is_final_does_not_change_the_months_fact(
    session: Session,
) -> None:
    broker = _position(session, "Broker", invest=True)
    card = _position(session, "Card", invest=False)
    _snapshot(session, dt.date(2026, 4, 11), [(broker, "1000"), (card, "500")])
    session.commit()
    assert _facts(session)[(2026, 4)].value == D("1000")
    broker.in_invest_portfolio = False
    card.in_invest_portfolio = True
    session.commit()
    assert _facts(session)[(2026, 4)].value == D("1000")
