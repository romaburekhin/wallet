"""Phase 4.2: GET /api/history/invest-by-asset (made-up round numbers only)."""

import datetime as dt
from decimal import Decimal

from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.db import engine
from app.main import app
from app.models import Instrument, Plan, PlanMonth, Position, Snapshot, SnapshotItem
from app.schemas.enums import AssetClass, SnapshotSource, SnapshotStatus
from app.services import history

client = TestClient(app)


def _instrument(session: Session, ticker: str, name: str, asset_class=AssetClass.SHARE):
    instrument = Instrument(asset_class=asset_class, ticker=ticker, name=name, ccy="RUB")
    session.add(instrument)
    session.flush()
    return instrument


def _position(
    session: Session,
    name: str,
    asset_class: AssetClass,
    instrument: Instrument | None = None,
    institution: str | None = None,
) -> Position:
    position = Position(
        name=name,
        asset_class=asset_class,
        ccy="RUB",
        institution=institution,
        instrument_id=instrument.id if instrument else None,
    )
    session.add(position)
    session.flush()
    return position


def _snapshot(
    session: Session,
    date: dt.date,
    status: SnapshotStatus = SnapshotStatus.FINAL,
    source: SnapshotSource = SnapshotSource.APP,
) -> Snapshot:
    snapshot = Snapshot(date=date, status=status, source=source)
    session.add(snapshot)
    session.flush()
    return snapshot


def _row(
    session: Session,
    snapshot: Snapshot,
    position: Position | None,
    value: str,
    *,
    flagged: bool = True,
    asset_class: AssetClass | None = None,
) -> None:
    session.add(
        SnapshotItem(
            snapshot_id=snapshot.id,
            position_id=position.id if position else None,
            asset_class=asset_class or (position.asset_class if position else AssetClass.CASH),
            ccy="RUB",
            fx_rate=Decimal(1),
            value_ccy=Decimal(value),
            value_base=Decimal(value),
            in_invest_portfolio=flagged,
        )
    )


def _get() -> dict:
    response = client.get("/api/history/invest-by-asset")
    assert response.status_code == 200, response.text
    return response.json()


def test_empty_database() -> None:
    assert _get() == {"assets": [], "weeks": []}


def test_same_instrument_at_two_institutions_merges(session: Session) -> None:
    stock = _instrument(session, "AAA", "Alpha")
    first = _position(session, "Alpha at A", AssetClass.SHARE, stock, "Broker A")
    second = _position(session, "Alpha at B", AssetClass.SHARE, stock, "Broker B")
    week = _snapshot(session, dt.date(2026, 1, 4))
    _row(session, week, first, "100000")
    _row(session, week, second, "2500.50")
    session.commit()

    body = _get()
    key = f"instrument:{stock.id}"
    assert body["assets"] == [
        {"key": key, "name": "Alpha", "ticker": "AAA", "asset_class": "share"}
    ]
    assert body["weeks"] == [
        {
            "snapshot_id": week.id,
            "date": "2026-01-04",
            "assets": [{"key": key, "asset_class": "share", "value_base": "102500.5000"}],
        }
    ]


def test_deposit_without_instrument_gets_a_position_key(session: Session) -> None:
    deposit = _position(session, "Term deposit", AssetClass.DEPOSIT, institution="Bank")
    week = _snapshot(session, dt.date(2026, 1, 4))
    _row(session, week, deposit, "50000")
    session.commit()

    body = _get()
    key = f"position:{deposit.id}"
    assert body["assets"] == [
        {"key": key, "name": "Term deposit", "ticker": None, "asset_class": "deposit"}
    ]
    assert body["weeks"][0]["assets"] == [
        {"key": key, "asset_class": "deposit", "value_base": "50000.0000"}
    ]


def test_unflagged_rows_are_excluded(session: Session) -> None:
    stock = _instrument(session, "AAA", "Alpha")
    other = _instrument(session, "BBB", "Beta")
    on = _position(session, "Alpha", AssetClass.SHARE, stock)
    off = _position(session, "Beta", AssetClass.SHARE, other)
    week = _snapshot(session, dt.date(2026, 1, 4))
    _row(session, week, on, "1000")
    _row(session, week, off, "9000", flagged=False)
    session.commit()

    body = _get()
    assert [asset["key"] for asset in body["assets"]] == [f"instrument:{stock.id}"]
    assert [value["key"] for value in body["weeks"][0]["assets"]] == [f"instrument:{stock.id}"]


def test_week_with_nothing_flagged_is_listed_empty(session: Session) -> None:
    stock = _instrument(session, "AAA", "Alpha")
    position = _position(session, "Alpha", AssetClass.SHARE, stock)
    empty = _snapshot(session, dt.date(2026, 1, 4))
    _row(session, empty, position, "1000", flagged=False)
    full = _snapshot(session, dt.date(2026, 1, 11))
    _row(session, full, position, "1000")
    session.commit()

    weeks = _get()["weeks"]
    assert [week["snapshot_id"] for week in weeks] == [empty.id, full.id]
    assert weeks[0]["assets"] == []
    assert len(weeks[1]["assets"]) == 1


def test_per_class_weeks_and_drafts_are_excluded(session: Session) -> None:
    stock = _instrument(session, "AAA", "Alpha")
    position = _position(session, "Alpha", AssetClass.SHARE, stock)
    legacy = _snapshot(session, dt.date(2026, 1, 4), source=SnapshotSource.LEGACY_IMPORT)
    _row(session, legacy, None, "5000", flagged=False)
    mixed = _snapshot(session, dt.date(2026, 1, 11))
    _row(session, mixed, position, "1000")
    _row(session, mixed, None, "5000", flagged=False)
    draft = _snapshot(session, dt.date(2026, 1, 18), status=SnapshotStatus.DRAFT)
    _row(session, draft, position, "1000")
    _snapshot(session, dt.date(2026, 1, 25))  # final but without rows
    good = _snapshot(session, dt.date(2026, 2, 1))
    _row(session, good, position, "1000")
    session.commit()

    assert [week["snapshot_id"] for week in _get()["weeks"]] == [good.id]


def test_weeks_equal_the_snapshot_points_of_invest_portfolio(session: Session) -> None:
    stock = _instrument(session, "AAA", "Alpha")
    position = _position(session, "Alpha", AssetClass.SHARE, stock)
    dates = [dt.date(2026, 1, 4), dt.date(2026, 1, 11), dt.date(2026, 2, 8)]
    for date in dates:
        _row(session, _snapshot(session, date), position, "1000")
    legacy = _snapshot(session, dt.date(2025, 12, 28), source=SnapshotSource.LEGACY_IMPORT)
    _row(session, legacy, None, "5000", flagged=False)
    _snapshot(session, dt.date(2026, 3, 1), status=SnapshotStatus.DRAFT)
    session.commit()

    points = client.get("/api/history/invest-portfolio").json()
    snapshot_dates = [point["date"] for point in points if point["source"] == "snapshot"]
    assert [week["date"] for week in _get()["weeks"]] == snapshot_dates
    assert len(snapshot_dates) == 3


def test_row_class_may_differ_between_weeks(session: Session) -> None:
    # The instrument is a bond now, but an older week saved the row as a fund.
    bond = _instrument(session, "AAA", "Alpha", AssetClass.BOND)
    position = _position(session, "Alpha", AssetClass.BOND, bond)
    old = _snapshot(session, dt.date(2026, 1, 4))
    _row(session, old, position, "1000", asset_class=AssetClass.FUND)
    new = _snapshot(session, dt.date(2026, 1, 11))
    _row(session, new, position, "2000")
    session.commit()

    body = _get()
    key = f"instrument:{bond.id}"
    assert body["assets"] == [{"key": key, "name": "Alpha", "ticker": "AAA", "asset_class": "bond"}]
    assert [week["assets"][0]["asset_class"] for week in body["weeks"]] == ["fund", "bond"]


def test_same_week_row_classes_stay_separate(session: Session) -> None:
    fund = _instrument(session, "AAA", "Alpha", AssetClass.FUND)
    first = _position(session, "Alpha one", AssetClass.FUND, fund, "Broker A")
    second = _position(session, "Alpha two", AssetClass.FUND, fund, "Broker B")
    week = _snapshot(session, dt.date(2026, 1, 4))
    _row(session, week, first, "1000")
    _row(session, week, second, "500", asset_class=AssetClass.SHARE)
    session.commit()

    values = _get()["weeks"][0]["assets"]
    assert [(value["asset_class"], value["value_base"]) for value in values] == [
        ("share", "500.0000"),
        ("fund", "1000.0000"),
    ]


def test_sort_order_is_class_enum_order_then_name(session: Session) -> None:
    crypto = _instrument(session, "CCC", "Coin", AssetClass.CRYPTO)
    share_b = _instrument(session, "BBB", "Beta", AssetClass.SHARE)
    share_a = _instrument(session, "AAA", "Alpha", AssetClass.SHARE)
    positions = [
        _position(session, "Coin", AssetClass.CRYPTO, crypto),
        _position(session, "Beta", AssetClass.SHARE, share_b),
        _position(session, "Alpha", AssetClass.SHARE, share_a),
        _position(session, "Zeta deposit", AssetClass.DEPOSIT),
        _position(session, "Cash box", AssetClass.CASH),
    ]
    week = _snapshot(session, dt.date(2026, 1, 4))
    for position in positions:
        _row(session, week, position, "100")
    session.commit()

    body = _get()
    expected = ["Cash box", "Zeta deposit", "Alpha", "Beta", "Coin"]
    assert [asset["name"] for asset in body["assets"]] == expected
    by_key = {asset["key"]: asset["name"] for asset in body["assets"]}
    assert [by_key[value["key"]] for value in body["weeks"][0]["assets"]] == expected


def test_current_instrument_is_used_for_names(session: Session) -> None:
    old = _instrument(session, "OLD", "Old name")
    new = _instrument(session, "NEW", "New name")
    position = _position(session, "Held", AssetClass.SHARE, old)
    week = _snapshot(session, dt.date(2026, 1, 4))
    _row(session, week, position, "1000")
    position.instrument_id = new.id
    session.commit()

    asset = _get()["assets"][0]
    assert asset["key"] == f"instrument:{new.id}"
    assert asset["name"] == "New name"
    assert asset["ticker"] == "NEW"


def test_manual_month_week_is_listed_here_but_replaced_in_invest_portfolio(
    session: Session,
) -> None:
    stock = _instrument(session, "AAA", "Alpha")
    position = _position(session, "Alpha", AssetClass.SHARE, stock)
    manual_week = _snapshot(session, dt.date(2026, 1, 11))
    _row(session, manual_week, position, "1000")
    plain_week = _snapshot(session, dt.date(2026, 2, 8))
    _row(session, plain_week, position, "2000")
    plan = Plan(
        year=2026,
        start_value=Decimal(0),
        annual_rate=Decimal("0.1"),
        tax_factor=Decimal(1),
        monthly_contribution=Decimal(0),
    )
    plan.months.append(PlanMonth(month=1, portfolio_fact=Decimal(5000)))
    session.add(plan)
    session.commit()

    points = client.get("/api/history/invest-portfolio").json()
    assert [(point["date"], point["source"]) for point in points] == [
        ("2026-01-11", "manual"),
        ("2026-02-08", "snapshot"),
    ]
    assert points[0]["value_base"] == "5000.0000"
    weeks = _get()["weeks"]
    assert [week["snapshot_id"] for week in weeks] == [manual_week.id, plain_week.id]
    assert weeks[0]["assets"][0]["value_base"] == "1000.0000"


def test_query_count_does_not_grow_with_weeks(session: Session) -> None:
    positions = [
        _position(session, f"Stock {n}", AssetClass.SHARE, _instrument(session, f"T{n}", f"S{n}"))
        for n in range(3)
    ]
    positions += [_position(session, f"Deposit {n}", AssetClass.DEPOSIT) for n in range(2)]
    for day in range(1, 11):
        week = _snapshot(session, dt.date(2026, 1, day))
        for position in positions:
            _row(session, week, position, "1000")
    session.commit()

    statements: list[str] = []

    def count(conn, cursor, statement, *args) -> None:
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", count)
    try:
        assert len(history.invest_by_asset(session).weeks) == 10
    finally:
        event.remove(engine, "before_cursor_execute", count)
    assert len(statements) == 4
