"""Position and instrument edits that revalue draft rows lock the draft week first.

Each race runs the real service functions in two sessions: the first one is paused just before
its commit, the second one must wait for it.
"""

import datetime as dt
import threading
from collections.abc import Callable
from decimal import Decimal

import pytest
from sqlalchemy import event, select, text
from sqlalchemy.orm import Session

from app.db import SessionLocal
from app.models import Position, Snapshot, SnapshotItem
from app.schemas.enums import SnapshotStatus
from app.schemas.instrument import InstrumentUpdate
from app.schemas.position import PositionUpdate
from app.schemas.snapshot import SnapshotItemInput
from app.services import catalog, checkin
from tests.test_checkin_api import D1, _create, _position, _put_rates, _share

D = Decimal


def _draft_with_loan() -> tuple[int, int]:
    loan = _position(name="Loan", asset_class="receivable", return_pct=50)
    draft = _create(D1)
    _save(loan["id"], draft["id"], "1000")
    return loan["id"], draft["id"]


def _save(position_id: int, snapshot_id: int, value: str, session: Session | None = None) -> None:
    rows = [SnapshotItemInput(position_id=position_id, value_ccy=D(value))]
    if session is not None:
        checkin.upsert_items(session, snapshot_id, rows)
        return
    with SessionLocal() as own:
        checkin.upsert_items(own, snapshot_id, rows)


def _patch_share(session: Session, position_id: int) -> None:
    catalog.update_position(session, position_id, PositionUpdate(return_pct=10))


class _Worker(threading.Thread):
    """Runs `call` in its own session; with `pause`, stops before the commit until released."""

    def __init__(self, call: Callable[[Session], object], pause: bool = False):
        super().__init__(daemon=True)
        self.call = call
        self.pause = pause
        self.paused = threading.Event()
        self.release = threading.Event()
        self.error: BaseException | None = None

    def run(self) -> None:
        with SessionLocal() as session:
            if self.pause:
                event.listen(session, "before_commit", self._wait)
            try:
                self.call(session)
            except BaseException as error:
                self.error = error

    def _wait(self, _session: Session) -> None:
        self.paused.set()
        self.release.wait(timeout=10)

    def finish(self) -> None:
        self.release.set()
        self.join(timeout=10)
        assert not self.is_alive()
        assert self.error is None, self.error


def _race(first: Callable[[Session], object], second: Callable[[Session], object]) -> None:
    holder = _Worker(first, pause=True)
    holder.start()
    assert holder.paused.wait(timeout=10), holder.error
    waiter = _Worker(second)
    waiter.start()
    try:
        waiter.join(timeout=1)
        assert waiter.is_alive(), f"did not wait for the first transaction: {waiter.error}"
    finally:
        holder.finish()
    waiter.finish()


def _row(snapshot_id: int, position_id: int) -> tuple[Decimal, int, Decimal]:
    with SessionLocal() as session:
        item = session.scalars(
            select(SnapshotItem).where(
                SnapshotItem.snapshot_id == snapshot_id, SnapshotItem.position_id == position_id
            )
        ).one()
        return item.value_ccy, item.return_pct, item.value_base


@pytest.mark.parametrize("patch_first", [False, True])
def test_share_patch_and_balance_save_do_not_lose_each_other(patch_first: bool) -> None:
    loan, draft = _draft_with_loan()

    def patch(session: Session) -> None:
        _patch_share(session, loan)

    def save(session: Session) -> None:
        _save(loan, draft, "3000", session)

    _race(*((patch, save) if patch_first else (save, patch)))
    assert _row(draft, loan) == (D("3000"), 10, D("300"))


def test_share_patch_does_not_touch_a_week_being_finalized() -> None:
    loan, draft = _draft_with_loan()
    _race(
        lambda session: checkin.finalize(session, draft),
        lambda session: _patch_share(session, loan),
    )
    assert _row(draft, loan) == (D("1000"), 50, D("500"))
    with SessionLocal() as session:
        assert session.get(Snapshot, draft).status == SnapshotStatus.FINAL
        assert session.get(Position, loan).return_pct == 10


def test_finalize_waits_for_a_share_patch() -> None:
    loan, draft = _draft_with_loan()
    _race(
        lambda session: _patch_share(session, loan),
        lambda session: checkin.finalize(session, draft),
    )
    assert _row(draft, loan) == (D("1000"), 10, D("100"))


def test_share_patch_reaches_a_week_reopened_while_it_waited() -> None:
    loan, draft = _draft_with_loan()
    with SessionLocal() as session:
        other = Snapshot(date=dt.date(2025, 12, 27), status=SnapshotStatus.FINAL, source="app")
        other.items.append(
            SnapshotItem(
                position_id=loan,
                asset_class="receivable",
                ccy="RUB",
                fx_rate=D(1),
                value_ccy=D(200),
                value_base=D(100),
                return_pct=50,
            )
        )
        session.add(other)
        session.commit()
        other_id = other.id

    def finalize_and_reopen(session: Session) -> None:
        session.execute(text("UPDATE snapshots SET status = 'final' WHERE id = :id"), {"id": draft})
        checkin.reopen(session, other_id, "typo")

    _race(finalize_and_reopen, lambda session: _patch_share(session, loan))
    assert _row(draft, loan) == (D("1000"), 50, D("500"))
    assert _row(other_id, loan) == (D("200"), 10, D("20"))


@pytest.mark.parametrize("edit", ["position", "instrument"])
def test_the_draft_is_locked_before_the_instrument_and_position(edit: str) -> None:
    """The price refresh locks the week and then the instrument, a balance save the week and
    then (through the foreign key) the position: taking them the other way round deadlocks."""
    share = _share()
    _put_rates(D1, USD="90")
    draft = _create(D1)["id"]
    with SessionLocal() as holder:
        holder.execute(text("SELECT 1 FROM snapshots WHERE id = :id FOR UPDATE"), {"id": draft})
        if edit == "position":
            worker = _Worker(
                lambda session: catalog.update_position(
                    session, share["id"], PositionUpdate(in_invest_portfolio=False)
                )
            )
        else:
            worker = _Worker(
                lambda session: catalog.update_instrument(
                    session, share["instrument_id"], InstrumentUpdate(ccy="RUB")
                )
            )
        worker.start()
        worker.join(timeout=1)
        assert worker.is_alive(), worker.error
        for table, row_id in (("instruments", share["instrument_id"]), ("positions", share["id"])):
            holder.execute(
                text(f"SELECT 1 FROM {table} WHERE id = :id FOR UPDATE NOWAIT"), {"id": row_id}
            )
        holder.rollback()
    worker.finish()
