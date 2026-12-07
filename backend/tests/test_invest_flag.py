"""Phase 4.1: the investment-portfolio flag is frozen per snapshot row."""

import datetime as dt
from decimal import Decimal

from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session

from alembic import command
from app.db import engine
from app.main import app
from app.models import Position, Snapshot, SnapshotItem, SnapshotRevision
from app.schemas.enums import AssetClass, SnapshotSource, SnapshotStatus
from app.services import checkin
from tests.conftest import BACKEND_DIR
from tests.test_checkin_api import (
    D1,
    D2,
    _by_position,
    _create,
    _finalize,
    _position,
    _upsert,
)
from tests.test_reopen_flow import _reopen

client = TestClient(app)


def _flag(detail: dict, position_id: int) -> bool:
    return _by_position(detail)[position_id]["in_invest_portfolio"]


def _toggle(position_id: int, value: bool) -> None:
    response = client.patch(f"/api/positions/{position_id}", json={"in_invest_portfolio": value})
    assert response.status_code == 200, response.text


def _detail(snapshot_id: int) -> dict:
    response = client.get(f"/api/snapshots/{snapshot_id}")
    assert response.status_code == 200, response.text
    return response.json()


# --- writing rows ---------------------------------------------------------------------------


def test_create_draft_copies_the_flag_from_the_position() -> None:
    on = _position(name="Broker", in_invest_portfolio=True)
    off = _position(name="Card", in_invest_portfolio=False)
    detail = _create(D1)
    assert _flag(detail, on["id"]) is True
    assert _flag(detail, off["id"]) is False


def test_upsert_of_a_new_row_copies_the_flag() -> None:
    on = _position(name="Broker", in_invest_portfolio=True)
    draft = _create(D1)
    assert client.delete(f"/api/snapshots/{draft['id']}/items/{on['id']}").status_code == 200
    detail = _upsert(draft["id"], [{"position_id": on["id"], "value_ccy": "10"}])
    assert _flag(detail, on["id"]) is True


def test_upsert_of_an_existing_draft_row_refreshes_the_flag() -> None:
    bank = _position(name="Broker", in_invest_portfolio=True)
    draft = _create(D1)
    # Written behind the API's back, e.g. an older draft: upsert re-copies from the position.
    with engine.begin() as conn:
        conn.execute(text("UPDATE snapshot_items SET in_invest_portfolio = false"))
    detail = _upsert(draft["id"], [{"position_id": bank["id"], "value_ccy": "10"}])
    assert _flag(detail, bank["id"]) is True


def test_patch_position_updates_the_open_draft_row_only() -> None:
    bank = _position(name="Broker", in_invest_portfolio=False)
    first = _create(D1)
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "10"}])
    _finalize(first["id"])
    draft = _create(D2)
    _toggle(bank["id"], True)
    assert _flag(_detail(draft["id"]), bank["id"]) is True
    assert _flag(_detail(first["id"]), bank["id"]) is False  # final week untouched
    _toggle(bank["id"], False)
    assert _flag(_detail(draft["id"]), bank["id"]) is False


def test_patch_position_updates_a_reopened_draft_row_and_leaves_finals() -> None:
    bank = _position(name="Broker", in_invest_portfolio=True)
    first = _create(D1)
    _upsert(first["id"], [{"position_id": bank["id"], "value_ccy": "10"}])
    _finalize(first["id"])
    second = _create(D2)
    _finalize(second["id"])
    _reopen(second["id"])
    _toggle(bank["id"], False)
    assert _flag(_detail(second["id"]), bank["id"]) is False  # reopened row follows
    assert _flag(_detail(first["id"]), bank["id"]) is True  # final week untouched
    _toggle(bank["id"], True)
    assert _flag(_detail(second["id"]), bank["id"]) is True
    assert _flag(_finalize(second["id"]), bank["id"]) is True


def test_patch_position_without_a_draft_touches_no_final_week() -> None:
    bank = _position(name="Broker", in_invest_portfolio=True)
    draft = _create(D1)
    _finalize(draft["id"])
    _toggle(bank["id"], False)
    assert _flag(_detail(draft["id"]), bank["id"]) is True


def _set_row_flag(snapshot_id: int, position_id: int, value: bool) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "UPDATE snapshot_items SET in_invest_portfolio = :v"
                " WHERE snapshot_id = :s AND position_id = :p"
            ),
            {"v": value, "s": snapshot_id, "p": position_id},
        )


def test_patch_with_an_unchanged_flag_still_syncs_a_diverged_reopened_row() -> None:
    bank = _position(name="Broker", in_invest_portfolio=True)
    draft = _create(D1)
    _finalize(draft["id"])
    _reopen(draft["id"])
    _set_row_flag(draft["id"], bank["id"], False)  # row differs from the position
    _toggle(bank["id"], True)  # position already true: the PATCH must still sync the row
    assert _flag(_detail(draft["id"]), bank["id"]) is True

    off = _position(name="Card", in_invest_portfolio=False)
    # The reverse direction.
    _upsert(draft["id"], [{"position_id": off["id"], "value_ccy": "5"}])
    _set_row_flag(draft["id"], off["id"], True)
    _toggle(off["id"], False)
    assert _flag(_detail(draft["id"]), off["id"]) is False


# --- reopened weeks -------------------------------------------------------------------------


def test_reopened_week_rows_follow_the_position_flag() -> None:
    old = _position(name="Old", in_invest_portfolio=True)
    draft = _create(D1)
    _upsert(draft["id"], [{"position_id": old["id"], "value_ccy": "10"}])
    _finalize(draft["id"])
    new = _position(name="New", in_invest_portfolio=True)
    _reopen(draft["id"])
    _toggle(old["id"], False)
    detail = _upsert(
        draft["id"],
        [
            {"position_id": old["id"], "value_ccy": "20"},
            {"position_id": new["id"], "value_ccy": "5"},
        ],
    )
    assert _flag(detail, old["id"]) is False
    assert _flag(detail, new["id"]) is True
    final = _finalize(draft["id"])
    assert _flag(final, old["id"]) is False


# --- revision log and discard -----------------------------------------------------------------


def test_serialize_items_includes_the_flag(session: Session) -> None:
    bank = _position(name="Broker", in_invest_portfolio=True)
    draft = _create(D1)
    _finalize(draft["id"])
    items = session.query(SnapshotItem).filter_by(snapshot_id=draft["id"]).all()
    assert checkin.serialize_items(items)[0]["in_invest_portfolio"] is True
    assert items[0].position_id == bank["id"]


def test_discarding_a_reopened_week_restores_the_row_flag_not_the_positions() -> None:
    bank = _position(name="Broker", in_invest_portfolio=True)
    draft = _create(D1)
    _finalize(draft["id"])
    _reopen(draft["id"])
    _toggle(bank["id"], False)
    assert _flag(_detail(draft["id"]), bank["id"]) is False
    assert client.delete(f"/api/snapshots/{draft['id']}").status_code == 204
    assert _flag(_detail(draft["id"]), bank["id"]) is True
    assert client.get(f"/api/positions/{bank['id']}").json()["in_invest_portfolio"] is False


def _strip_flag_from_revision(session: Session, snapshot_id: int) -> None:
    revision = session.query(SnapshotRevision).filter_by(snapshot_id=snapshot_id).one()
    revision.items_before = [
        {k: v for k, v in row.items() if k != "in_invest_portfolio"}
        for row in revision.items_before
    ]
    session.commit()


def test_known_limitation_old_revision_without_the_key_falls_back_to_the_rows_current_flag(
    session: Session,
) -> None:
    """Documents a known limitation, not the desired behaviour: a pre-4.1 revision has no flag,
    so the discard takes the reopened row's current flag (which follows the position)."""
    bank = _position(name="Broker", in_invest_portfolio=True)
    draft = _create(D1)
    _finalize(draft["id"])
    _reopen(draft["id"])
    _toggle(bank["id"], False)  # the reopened row follows to False
    _strip_flag_from_revision(session, draft["id"])
    assert client.delete(f"/api/snapshots/{draft['id']}").status_code == 204
    # No key in the log: the draft row's flag (which followed the position) is used.
    assert _flag(_detail(draft["id"]), bank["id"]) is False


def test_discard_of_an_old_revision_falls_back_to_the_position_without_a_draft_row(
    session: Session,
) -> None:
    bank = _position(name="Broker", in_invest_portfolio=True)
    draft = _create(D1)
    _finalize(draft["id"])
    _reopen(draft["id"])
    assert client.delete(f"/api/snapshots/{draft['id']}/items/{bank['id']}").status_code == 200
    _toggle(bank["id"], False)
    _strip_flag_from_revision(session, draft["id"])
    assert client.delete(f"/api/snapshots/{draft['id']}").status_code == 204
    assert _flag(_detail(draft["id"]), bank["id"]) is False


# --- migration backfill ---------------------------------------------------------------------


def test_migration_backfills_from_positions_and_leaves_legacy_rows_false() -> None:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    command.downgrade(config, "1e1fc000bbcf")
    try:
        with engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO positions (name, asset_class, ccy, is_active, in_invest_portfolio)"
                    " VALUES ('On', 'bank_cash', 'RUB', true, true),"
                    " ('Off', 'bank_cash', 'RUB', true, false)"
                )
            )
            conn.execute(
                text(
                    "INSERT INTO snapshots (date, status, source)"
                    " VALUES ('2026-01-03', 'final', 'app')"
                )
            )
            conn.execute(
                text(
                    "INSERT INTO snapshot_items"
                    " (snapshot_id, position_id, asset_class, ccy, fx_rate, value_ccy, value_base)"
                    " SELECT s.id, p.id, 'bank_cash', 'RUB', 1, 10, 10"
                    " FROM snapshots s, positions p"
                )
            )
            conn.execute(
                text(
                    "INSERT INTO snapshot_items"
                    " (snapshot_id, position_id, asset_class, ccy, fx_rate, value_ccy, value_base)"
                    " SELECT id, NULL, 'bank_cash', 'RUB', 1, 10, 10 FROM snapshots"
                )
            )
        command.upgrade(config, "head")
        with engine.connect() as conn:
            rows = conn.execute(
                text(
                    "SELECT p.name, si.in_invest_portfolio FROM snapshot_items si"
                    " LEFT JOIN positions p ON p.id = si.position_id ORDER BY p.name NULLS LAST"
                )
            ).all()
    finally:
        command.upgrade(config, "head")
    assert [tuple(row) for row in rows] == [("Off", False), ("On", True), (None, False)]


# --- history endpoint -----------------------------------------------------------------------


def _seed_final(
    session: Session,
    date: dt.date,
    rows: list[tuple[Position | None, str, bool]],
    source: SnapshotSource = SnapshotSource.APP,
) -> None:
    snapshot = Snapshot(date=date, status=SnapshotStatus.FINAL, source=source)
    session.add(snapshot)
    session.flush()
    for position, value, flag in rows:
        session.add(
            SnapshotItem(
                snapshot_id=snapshot.id,
                position_id=None if position is None else position.id,
                asset_class=AssetClass.BANK_CASH,
                ccy="RUB",
                fx_rate=Decimal(1),
                value_ccy=Decimal(value),
                value_base=Decimal(value),
                in_invest_portfolio=flag,
            )
        )
    session.commit()


def _bank(session: Session, name: str) -> Position:
    position = Position(name=name, asset_class=AssetClass.BANK_CASH, ccy="RUB")
    session.add(position)
    session.flush()
    return position


def _put_plan_month(year: int, month: int, portfolio_fact: str) -> None:
    params = {
        "start_value": "100000",
        "annual_rate": "0.10",
        "tax_factor": "1",
        "monthly_contribution": "0",
    }
    assert client.put(f"/api/plans/{year}", json=params).status_code == 200
    response = client.put(
        f"/api/plans/{year}/months/{month}", json={"portfolio_fact": portfolio_fact}
    )
    assert response.status_code == 200, response.text


def _history() -> list[dict]:
    response = client.get("/api/history/invest-portfolio")
    assert response.status_code == 200, response.text
    return response.json()


def test_history_is_empty_without_data() -> None:
    assert _history() == []


def test_history_snapshot_points_sum_flagged_rows_and_may_be_zero(session: Session) -> None:
    broker, card = _bank(session, "Broker"), _bank(session, "Card")
    _seed_final(session, dt.date(2026, 1, 3), [(broker, "1000.50", True), (card, "7", False)])
    _seed_final(session, dt.date(2026, 1, 10), [(card, "7", False)])
    assert _history() == [
        {"date": "2026-01-03", "value_base": "1000.5000", "source": "snapshot"},
        {"date": "2026-01-10", "value_base": "0.0000", "source": "snapshot"},
    ]


def test_history_skips_weeks_with_a_row_without_position_and_drafts(session: Session) -> None:
    broker = _bank(session, "Broker")
    _seed_final(session, dt.date(2026, 1, 3), [(None, "50", False)], SnapshotSource.LEGACY_IMPORT)
    _seed_final(session, dt.date(2026, 1, 10), [(broker, "5", True), (None, "50", False)])
    draft = Snapshot(
        date=dt.date(2026, 1, 17), status=SnapshotStatus.DRAFT, source=SnapshotSource.APP
    )
    session.add(draft)
    session.flush()
    session.add(
        SnapshotItem(
            snapshot_id=draft.id,
            position_id=broker.id,
            asset_class=AssetClass.BANK_CASH,
            ccy="RUB",
            fx_rate=Decimal(1),
            value_ccy=Decimal(9),
            value_base=Decimal(9),
            in_invest_portfolio=True,
        )
    )
    session.commit()
    assert _history() == []


def test_history_gives_no_point_for_a_final_week_without_rows(session: Session) -> None:
    _seed_final(session, dt.date(2026, 1, 3), [])
    assert _history() == []


def test_history_reads_the_frozen_flag_not_the_position(session: Session) -> None:
    broker = _bank(session, "Broker")
    _seed_final(session, dt.date(2026, 1, 3), [(broker, "100", True)])
    broker.in_invest_portfolio = False
    session.commit()
    assert _history()[0]["value_base"] == "100.0000"


def test_history_manual_point_replaces_the_months_weekly_points(session: Session) -> None:
    broker = _bank(session, "Broker")
    _seed_final(session, dt.date(2026, 1, 25), [(broker, "10", True)])
    _seed_final(session, dt.date(2026, 2, 7), [(broker, "20", True)])
    _seed_final(session, dt.date(2026, 2, 14), [(broker, "30", True)])
    _seed_final(session, dt.date(2026, 3, 7), [(broker, "40", True)])
    _put_plan_month(2026, 2, "250000.50")
    assert _history() == [
        {"date": "2026-01-25", "value_base": "10.0000", "source": "snapshot"},
        {"date": "2026-02-14", "value_base": "250000.5000", "source": "manual"},
        {"date": "2026-03-07", "value_base": "40.0000", "source": "snapshot"},
    ]


def test_history_manual_fact_of_one_year_keeps_the_same_month_of_another_year(
    session: Session,
) -> None:
    broker = _bank(session, "Broker")
    _seed_final(session, dt.date(2025, 2, 1), [(broker, "10", True)])
    _seed_final(session, dt.date(2025, 2, 8), [(broker, "11", True)])
    _seed_final(session, dt.date(2026, 2, 7), [(broker, "20", True)])
    _put_plan_month(2026, 2, "300000")
    assert _history() == [
        {"date": "2025-02-01", "value_base": "10.0000", "source": "snapshot"},
        {"date": "2025-02-08", "value_base": "11.0000", "source": "snapshot"},
        {"date": "2026-02-07", "value_base": "300000.0000", "source": "manual"},
    ]


def test_history_manual_point_is_dated_at_the_last_final_snapshot_of_any_source(
    session: Session,
) -> None:
    broker = _bank(session, "Broker")
    _seed_final(session, dt.date(2026, 2, 7), [(broker, "20", True)])
    _seed_final(session, dt.date(2026, 2, 21), [(None, "99", False)], SnapshotSource.LEGACY_IMPORT)
    _put_plan_month(2026, 2, "300000")
    assert _history() == [{"date": "2026-02-21", "value_base": "300000.0000", "source": "manual"}]


def test_history_manual_point_without_a_snapshot_uses_the_month_end() -> None:
    _put_plan_month(2026, 2, "300000")
    _put_plan_month(2024, 2, "1")  # leap year
    assert [(p["date"], p["source"]) for p in _history()] == [
        ("2024-02-29", "manual"),
        ("2026-02-28", "manual"),
    ]


def test_history_ignores_a_draft_when_dating_a_manual_point(session: Session) -> None:
    session.add(
        Snapshot(date=dt.date(2026, 2, 21), status=SnapshotStatus.DRAFT, source=SnapshotSource.APP)
    )
    session.commit()
    _put_plan_month(2026, 2, "300000")
    assert _history()[0]["date"] == "2026-02-28"


def test_history_ignores_plan_months_without_a_portfolio_fact(session: Session) -> None:
    broker = _bank(session, "Broker")
    _seed_final(session, dt.date(2026, 2, 7), [(broker, "20", True)])
    _put_plan_month(2026, 2, "1")
    client.put("/api/plans/2026/months/2", json={"contribution": "500"})  # clears the fact
    assert _history() == [{"date": "2026-02-07", "value_base": "20.0000", "source": "snapshot"}]
