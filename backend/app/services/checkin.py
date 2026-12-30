"""Weekly check-in: draft lifecycle (create, edit rows, finalize, reopen) and FX rates.

Every public function runs in one transaction: it commits on success and rolls back on any
error. Routers call these and then render the result with `snapshot_views.get_detail`.
"""

import datetime as dt
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from decimal import Decimal

from sqlalchemy import delete, exists, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import (
    Currency,
    FxRate,
    Position,
    Snapshot,
    SnapshotItem,
    SnapshotRevision,
)
from app.providers.cbr import FxProviderError, FxRateProvider
from app.schemas.enums import AssetClass, FxSource, PriceOrigin, SnapshotSource, SnapshotStatus
from app.schemas.fx_rate import FxRateInput
from app.schemas.snapshot import SnapshotCreate, SnapshotItemInput, SnapshotUpdate
from app.services.catalog import SECURITY_CLASSES, _raise_for_integrity_error
from app.services.errors import Conflict, NotFound, UpstreamError, ValidationFailed
from app.services.fx import require_rate
from app.services.valuation import value_base_of, value_ccy_of

# NUMERIC(20,4) holds |value| < 10^16.
_MAX_VALUE = Decimal(10) ** 16


@contextmanager
def _transaction(session: Session) -> Iterator[None]:
    """Commit on success, roll back on any error; DB constraint races become 409/422."""
    try:
        yield
        session.commit()
        session.expire_all()  # readers see exactly what the database stored
    except IntegrityError as error:
        session.rollback()
        constraint = getattr(getattr(error.orig, "diag", None), "constraint_name", None)
        if constraint == "uq_snapshots_one_draft":
            raise Conflict("Another draft is already open") from error
        if constraint == "uq_fx_rates_date_ccy":
            raise Conflict("FX rates for this date were changed concurrently; retry") from error
        _raise_for_integrity_error(error, "Snapshot")
    except BaseException:
        session.rollback()
        raise


# --- shared helpers -----------------------------------------------------------------------


def base_currency(session: Session) -> str:
    code = session.scalar(select(Currency.code).where(Currency.is_base.is_(True)))
    if code is None:
        raise RuntimeError("No base currency configured")
    return code


def rates_on(session: Session, date: dt.date) -> dict[str, Decimal]:
    """Stored rates (ccy -> base) for exactly this date."""
    rows = session.execute(select(FxRate.ccy, FxRate.rate_to_base).where(FxRate.date == date))
    return {ccy: rate for ccy, rate in rows}


def _get_snapshot(session: Session, snapshot_id: int) -> Snapshot:
    """Load and lock the snapshot row (SELECT ... FOR UPDATE): used by write paths only."""
    snapshot = session.scalar(
        select(Snapshot)
        .where(Snapshot.id == snapshot_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if snapshot is None:
        raise NotFound(f"Snapshot {snapshot_id} not found")
    return snapshot


def _get_draft(session: Session, snapshot_id: int) -> Snapshot:
    snapshot = _get_snapshot(session, snapshot_id)
    if snapshot.status != SnapshotStatus.DRAFT:
        raise Conflict("Snapshot is final; reopen it to edit")
    return snapshot


def _other_draft_exists(session: Session) -> bool:
    return (
        session.scalar(select(Snapshot.id).where(Snapshot.status == SnapshotStatus.DRAFT).limit(1))
        is not None
    )


def _is_reopened(session: Session, snapshot_id: int) -> bool:
    """A draft that has a revision row is a reopened final snapshot, not a check-in draft."""
    return (
        session.scalar(
            select(SnapshotRevision.id).where(SnapshotRevision.snapshot_id == snapshot_id).limit(1)
        )
        is not None
    )


def validate_row_fields(
    asset_class: AssetClass, qty: Decimal | None, price: Decimal | None, value_ccy: Decimal | None
) -> None:
    """Securities and crypto: qty + price, no value_ccy. Everything else: value_ccy only.
    A liability balance must be zero or negative."""
    if asset_class in SECURITY_CLASSES:
        if qty is None or price is None:
            raise ValidationFailed(f"qty and price are required for {asset_class.value}")
        if value_ccy is not None:
            raise ValidationFailed(f"value_ccy must not be set for {asset_class.value}")
        if qty < 0 or price < 0:
            raise ValidationFailed("qty and price must not be negative")
        return
    if value_ccy is None:
        raise ValidationFailed(f"value_ccy is required for {asset_class.value}")
    if qty is not None or price is not None:
        raise ValidationFailed(f"qty and price must not be set for {asset_class.value}")
    if asset_class == AssetClass.LIABILITY and value_ccy > 0:
        raise ValidationFailed("A liability value must be zero or negative")


def _item_fields(
    position: Position,
    asset_class: AssetClass,
    ccy: str,
    qty: Decimal | None,
    price: Decimal | None,
    value_ccy: Decimal | None,
    return_pct: int,
    rates: dict[str, Decimal],
    date: dt.date,
    base_ccy: str,
) -> dict:
    """Validated column values for one item, valued in `ccy`. Raises MissingFxRate if the
    rate is absent."""
    validate_row_fields(asset_class, qty, price, value_ccy)
    if asset_class in SECURITY_CLASSES:
        computed = value_ccy_of(qty=qty, price=price)
    else:
        computed = value_ccy_of(balance=value_ccy)
    if abs(computed) >= _MAX_VALUE:
        raise ValidationFailed(f"Value for {position.name} is too large")
    fx_rate = require_rate(rates, ccy, date, base_ccy)
    value_base = value_base_of(computed, fx_rate, return_pct)
    if abs(value_base) >= _MAX_VALUE:
        raise ValidationFailed(f"Value for {position.name} is too large in {base_ccy}")
    return {
        "asset_class": asset_class,
        "qty": qty,
        "price": price,
        "ccy": ccy,
        "fx_rate": fx_rate,
        "value_ccy": computed,
        "value_base": value_base,
        "return_pct": return_pct,
    }


# --- create / discard ---------------------------------------------------------------------


def _prefetch_cbr_rates(
    session: Session, provider: FxRateProvider, date: dt.date
) -> dict[str, Decimal]:
    """Rates the CBR has for the currencies that are missing on `date`; {} if it fails.

    Runs before the write transaction opens, so a slow network never holds a lock. One
    request: whatever it lacks is simply absent and falls back to the latest known rate.
    """
    base_ccy = base_currency(session)
    have = set(rates_on(session, date))
    missing = sorted(
        set(session.scalars(select(Currency.code).where(Currency.code != base_ccy))) - have
    )
    if not missing:
        return {}
    try:
        return provider.fetch_rates(date, missing).rates
    except FxProviderError:
        return {}


def _fill_missing_rates(session: Session, date: dt.date, cbr_rates: dict[str, Decimal]) -> None:
    """Rates already stored for the date stay. Missing ones come from the CBR (source cbr);
    whatever the CBR could not give is copied from the latest known rate (source manual)."""
    have = set(rates_on(session, date))
    for ccy, rate in cbr_rates.items():
        if ccy not in have:
            session.add(FxRate(date=date, ccy=ccy, rate_to_base=rate, source=FxSource.CBR))
    session.flush()
    _copy_latest_rates(session, date)


def _copy_latest_rates(session: Session, date: dt.date) -> None:
    """Fill rates the new date lacks from the latest known ones (source manual)."""
    have = set(rates_on(session, date))
    latest = session.scalars(
        select(FxRate)
        .ext(distinct_on(FxRate.ccy))
        .where(FxRate.date < date)
        .order_by(FxRate.ccy, FxRate.date.desc())
    )
    for rate in latest:
        if rate.ccy not in have:
            session.add(
                FxRate(
                    date=date, ccy=rate.ccy, rate_to_base=rate.rate_to_base, source=FxSource.MANUAL
                )
            )
    session.flush()


def _starting_values(
    position: Position, previous: SnapshotItem | None
) -> dict[str, Decimal | None]:
    """qty / price / value_ccy a draft row starts with, given the position's last known row.

    Class-kind changes: security -> balance copies the old qty x price as the balance;
    balance -> security starts at qty 0, price 0.
    """
    is_security = position.asset_class in SECURITY_CLASSES
    if is_security:
        if previous is not None and previous.qty is not None and previous.price is not None:
            return {"qty": previous.qty, "price": previous.price, "value_ccy": None}
        return {"qty": Decimal(0), "price": Decimal(0), "value_ccy": None}
    balance = previous.value_ccy if previous is not None else Decimal(0)
    if position.asset_class == AssetClass.LIABILITY and balance > 0:
        balance = Decimal(0)
    return {"qty": None, "price": None, "value_ccy": balance}


def _draft_origin(
    position: Position, previous: SnapshotItem | None
) -> tuple[PriceOrigin | None, dt.date | None]:
    """Origin and quote date a draft row starts with: priced rows are `carried` with last week's
    quote date; balance rows have neither."""
    if position.asset_class not in SECURITY_CLASSES:
        return None, None
    if previous is not None and previous.price is not None:
        return PriceOrigin.CARRIED, previous.price_date
    return PriceOrigin.CARRIED, None


def _previous_final_items(session: Session, date: dt.date) -> dict[int, SnapshotItem]:
    """Rows (by position) of the latest final position-level week before `date`."""
    source = session.scalar(
        select(Snapshot)
        .where(
            Snapshot.status == SnapshotStatus.FINAL,
            Snapshot.date < date,
            exists().where(
                SnapshotItem.snapshot_id == Snapshot.id, SnapshotItem.position_id.is_not(None)
            ),
        )
        .order_by(Snapshot.date.desc())
        .limit(1)
    )
    if source is None:
        return {}
    return {
        item.position_id: item
        for item in session.scalars(
            select(SnapshotItem).where(
                SnapshotItem.snapshot_id == source.id, SnapshotItem.position_id.is_not(None)
            )
        )
        if item.position_id is not None
    }


def _origin_after_upsert(
    item: SnapshotItem | None,
    asset_class: AssetClass,
    price: Decimal | None,
    previous: SnapshotItem | None,
) -> tuple[PriceOrigin | None, dt.date | None]:
    """Origin and quote date of a row after a check-in upsert.

    A changed price was typed: `manual`. A quantity-only change or the same price keeps the origin
    (the editor always sends qty and price together). A row with no stored price yet (a new row
    such as "Add to this week" / "Restore archived" / "Undo remove", or a balance row turned into
    a priced one) is `carried` only if its price equals the position's price in the latest final
    week before this one (`previous`) or is 0 (a placeholder); any other price was typed: `manual`.
    """
    if asset_class not in SECURITY_CLASSES or price is None:
        return None, None
    if item is not None and item.price is not None and item.price_origin is not None:
        if price == item.price:
            return item.price_origin, item.price_date
        return PriceOrigin.MANUAL, None
    if previous is not None and previous.price is not None and price == previous.price:
        return PriceOrigin.CARRIED, previous.price_date
    if price == 0:
        return PriceOrigin.CARRIED, None
    return PriceOrigin.MANUAL, None


def _require_after_latest_final(
    session: Session, date: dt.date, exclude_id: int | None = None
) -> None:
    """409 unless `date` is after the latest final snapshot (optionally ignoring one row)."""
    query = select(Snapshot.date).where(Snapshot.status == SnapshotStatus.FINAL)
    if exclude_id is not None:
        query = query.where(Snapshot.id != exclude_id)
    latest_final_date = session.scalar(query.order_by(Snapshot.date.desc()).limit(1))
    if latest_final_date is not None and date <= latest_final_date:
        raise Conflict(
            f"The date must be after the latest final snapshot ({latest_final_date.isoformat()})"
        )


def create_draft(session: Session, payload: SnapshotCreate, provider: FxRateProvider) -> Snapshot:
    cbr_rates = _prefetch_cbr_rates(session, provider, payload.date)
    with _transaction(session):
        if session.scalar(select(Snapshot.id).where(Snapshot.date == payload.date)) is not None:
            raise Conflict(f"A snapshot for {payload.date.isoformat()} already exists")
        if _other_draft_exists(session):
            raise Conflict("Another draft exists; finalize or discard it first")
        _require_after_latest_final(session, payload.date)

        source = session.scalar(
            select(Snapshot)
            .where(
                Snapshot.status == SnapshotStatus.FINAL,
                exists().where(
                    SnapshotItem.snapshot_id == Snapshot.id, SnapshotItem.position_id.is_not(None)
                ),
            )
            .order_by(Snapshot.date.desc())
            .limit(1)
        )
        previous_by_position: dict[int, SnapshotItem] = {}
        if source is not None:
            previous_by_position = {
                item.position_id: item
                for item in session.scalars(
                    select(SnapshotItem).where(
                        SnapshotItem.snapshot_id == source.id, SnapshotItem.position_id.is_not(None)
                    )
                )
                if item.position_id is not None
            }

        snapshot = Snapshot(
            date=payload.date,
            status=SnapshotStatus.DRAFT,
            source=SnapshotSource.APP,
            note=payload.note,
        )
        session.add(snapshot)
        session.flush()

        _fill_missing_rates(session, payload.date, cbr_rates)
        rates = rates_on(session, payload.date)
        base_ccy = base_currency(session)
        active = session.scalars(
            select(Position).where(Position.is_active.is_(True)).order_by(Position.id)
        )
        for position in active:
            values = _starting_values(position, previous_by_position.get(position.id))
            fields = _item_fields(
                position,
                position.asset_class,
                position.ccy,
                values["qty"],
                values["price"],
                values["value_ccy"],
                position.return_pct,
                rates,
                payload.date,
                base_ccy,
            )
            origin, price_date = _draft_origin(position, previous_by_position.get(position.id))
            session.add(
                SnapshotItem(
                    snapshot_id=snapshot.id,
                    position_id=position.id,
                    in_invest_portfolio=position.in_invest_portfolio,
                    price_origin=origin,
                    price_date=price_date,
                    **fields,
                )
            )
    return snapshot


def update_draft(
    session: Session, snapshot_id: int, payload: SnapshotUpdate, provider: FxRateProvider
) -> Snapshot:
    """Change a check-in draft's date and/or note (only fields that were sent).

    A new date gets rates exactly as create does, and every row is revalued at them, in one
    transaction. Rates stored for the old date stay. A note-only change never calls the CBR.
    """
    new_date = payload.date if "date" in payload.model_fields_set else None
    cbr_rates: dict[str, Decimal] = {}
    if new_date is not None:
        # Unlocked pre-check to skip the network call; every rule is checked again under the lock.
        current = session.execute(
            select(Snapshot.date, Snapshot.status).where(Snapshot.id == snapshot_id)
        ).one_or_none()
        if (
            current is not None
            and current.status == SnapshotStatus.DRAFT
            and current.date != new_date
            and not _is_reopened(session, snapshot_id)
            and session.scalar(select(Snapshot.id).where(Snapshot.date == new_date)) is None
        ):
            try:
                _require_after_latest_final(session, new_date, exclude_id=snapshot_id)
            except Conflict:
                pass  # the locked check below raises it; no point calling the CBR
            else:
                cbr_rates = _prefetch_cbr_rates(session, provider, new_date)
        session.rollback()  # end the read transaction before the write one begins
    with _transaction(session):
        snapshot = _get_draft(session, snapshot_id)
        if _is_reopened(session, snapshot_id):
            raise Conflict("A reopened week cannot be changed here; cancel or finalize the edit")
        if "note" in payload.model_fields_set:
            snapshot.note = payload.note
        if new_date is None or new_date == snapshot.date:
            return snapshot
        if (
            session.scalar(
                select(Snapshot.id).where(Snapshot.date == new_date, Snapshot.id != snapshot_id)
            )
            is not None
        ):
            raise Conflict(f"A snapshot for {new_date.isoformat()} already exists")
        _require_after_latest_final(session, new_date, exclude_id=snapshot_id)

        snapshot.date = new_date
        session.flush()
        _fill_missing_rates(session, new_date, cbr_rates)
        rates = rates_on(session, new_date)
        base_ccy = base_currency(session)
        for item in session.scalars(
            select(SnapshotItem).where(SnapshotItem.snapshot_id == snapshot_id)
        ):
            item.fx_rate = require_rate(rates, item.ccy, new_date, base_ccy)
            item.value_base = value_base_of(item.value_ccy, item.fx_rate, item.return_pct)
            if abs(item.value_base) >= _MAX_VALUE:
                raise ValidationFailed(f"The {item.ccy} rate makes a row too large")
    return snapshot


def _dec(value: str | None) -> Decimal | None:
    return None if value is None else Decimal(value)


def _restored_flag(session: Session, row: dict, draft_flags: dict[int, bool]) -> bool:
    """The flag a logged row had. Revisions written before the flag existed lack the key; they
    fall back to the flag of the row currently in the reopened draft, then to the position's
    current flag (false for a row without a position)."""
    if "in_invest_portfolio" in row:
        return bool(row["in_invest_portfolio"])
    if row["position_id"] is None:
        return False
    if row["position_id"] in draft_flags:
        return draft_flags[row["position_id"]]
    position = session.get(Position, row["position_id"])
    return position.in_invest_portfolio if position is not None else False


def _restored_origin(row: dict) -> dict[str, PriceOrigin | dt.date | None]:
    """The price origin and quote date a logged row had. Revisions written before phase 5 lack
    the keys; their priced rows count as typed by hand, like the migration's backfill."""
    if "price_origin" in row:
        origin = PriceOrigin(row["price_origin"]) if row["price_origin"] else None
        price_date = dt.date.fromisoformat(row["price_date"]) if row.get("price_date") else None
        return {"price_origin": origin, "price_date": price_date}
    priced = row["position_id"] is not None and row["price"] is not None
    return {"price_origin": PriceOrigin.MANUAL if priced else None, "price_date": None}


def discard_draft(session: Session, snapshot_id: int) -> None:
    """Delete a check-in draft; for a reopened snapshot, cancel the edit instead; a final
    snapshot is deleted for good with its items and revision log (FX rates stay).

    Cancelling restores the items exactly as logged in the latest open revision, sets the
    status back to final with the original finalized_at, and keeps the revision row
    (stamped with cancelled_at) as the record that a reopen happened.
    """
    with _transaction(session):
        snapshot = _get_snapshot(session, snapshot_id)
        if snapshot.status != SnapshotStatus.DRAFT:
            # snapshot_items cascade in the DB; snapshot_revisions are RESTRICT, so go first.
            session.execute(
                delete(SnapshotRevision).where(SnapshotRevision.snapshot_id == snapshot_id)
            )
            session.delete(snapshot)
            return
        revision = session.scalar(
            select(SnapshotRevision)
            .where(SnapshotRevision.snapshot_id == snapshot_id)
            .where(SnapshotRevision.cancelled_at.is_(None))
            .order_by(SnapshotRevision.id.desc())
            .limit(1)
        )
        if revision is None:
            if _is_reopened(session, snapshot_id):
                raise Conflict("This snapshot has no open reopen to cancel")
            session.delete(snapshot)
            return
        draft_items = list(
            session.scalars(select(SnapshotItem).where(SnapshotItem.snapshot_id == snapshot_id))
        )
        draft_flags = {
            item.position_id: item.in_invest_portfolio
            for item in draft_items
            if item.position_id is not None
        }
        for item in draft_items:
            session.delete(item)
        session.flush()
        for row in revision.items_before:
            session.add(
                SnapshotItem(
                    snapshot_id=snapshot_id,
                    position_id=row["position_id"],
                    asset_class=AssetClass(row["asset_class"]),
                    qty=_dec(row["qty"]),
                    price=_dec(row["price"]),
                    ccy=row["ccy"],
                    fx_rate=_dec(row["fx_rate"]),
                    value_ccy=_dec(row["value_ccy"]),
                    value_base=_dec(row["value_base"]),
                    # Revisions written before the share existed lack the key.
                    return_pct=row.get("return_pct", 100),
                    in_invest_portfolio=_restored_flag(session, row, draft_flags),
                    **_restored_origin(row),
                )
            )
        snapshot.status = SnapshotStatus.FINAL
        snapshot.finalized_at = revision.finalized_at_before
        revision.cancelled_at = dt.datetime.now(dt.UTC)


# --- rows ---------------------------------------------------------------------------------


def upsert_items(session: Session, snapshot_id: int, rows: Sequence[SnapshotItemInput]) -> None:
    """All-or-nothing: if any row is invalid, none is applied."""
    with _transaction(session):
        snapshot = _get_draft(session, snapshot_id)
        reopened = _is_reopened(session, snapshot_id)
        position_ids = [row.position_id for row in rows]
        if len(set(position_ids)) != len(position_ids):
            raise ValidationFailed("Each position may appear only once per request")
        positions = {
            p.id: p for p in session.scalars(select(Position).where(Position.id.in_(position_ids)))
        }
        missing = sorted(set(position_ids) - set(positions))
        if missing:
            raise ValidationFailed(f"Unknown position(s): {', '.join(map(str, missing))}")

        rates = rates_on(session, snapshot.date)
        base_ccy = base_currency(session)
        previous_by_position = _previous_final_items(session, snapshot.date)
        existing = {
            item.position_id: item
            for item in session.scalars(
                select(SnapshotItem).where(SnapshotItem.snapshot_id == snapshot_id)
            )
        }
        for row in rows:
            item = existing.get(row.position_id)
            position = positions[row.position_id]
            # A reopened snapshot keeps the class, currency and return share its row had (a
            # later change to the position must not rewrite the past); a check-in draft follows
            # the position.
            keep_row = item is not None and reopened
            asset_class = item.asset_class if keep_row else position.asset_class
            ccy = item.ccy if keep_row else position.ccy
            return_pct = item.return_pct if keep_row else position.return_pct
            fields = _item_fields(
                position,
                asset_class,
                ccy,
                row.qty,
                row.price,
                row.value_ccy,
                return_pct,
                rates,
                snapshot.date,
                base_ccy,
            )
            origin, price_date = _origin_after_upsert(
                item, asset_class, row.price, previous_by_position.get(row.position_id)
            )
            if item is None:
                session.add(
                    SnapshotItem(
                        snapshot_id=snapshot_id,
                        position_id=row.position_id,
                        in_invest_portfolio=position.in_invest_portfolio,
                        price_origin=origin,
                        price_date=price_date,
                        **fields,
                    )
                )
            else:
                for field, value in fields.items():
                    setattr(item, field, value)
                item.price_origin = origin
                item.price_date = price_date
                if not keep_row:  # a reopened week keeps the flag its row was saved with
                    item.in_invest_portfolio = position.in_invest_portfolio


def delete_item(session: Session, snapshot_id: int, position_id: int) -> None:
    with _transaction(session):
        _get_draft(session, snapshot_id)
        item = session.scalar(
            select(SnapshotItem).where(
                SnapshotItem.snapshot_id == snapshot_id, SnapshotItem.position_id == position_id
            )
        )
        if item is None:
            raise NotFound(f"Position {position_id} has no row in snapshot {snapshot_id}")
        session.delete(item)


# --- finalize / reopen --------------------------------------------------------------------


def finalize(session: Session, snapshot_id: int) -> None:
    with _transaction(session):
        snapshot = _get_draft(session, snapshot_id)
        snapshot.status = SnapshotStatus.FINAL
        snapshot.finalized_at = dt.datetime.now(dt.UTC)


def serialize_items(items: Sequence[SnapshotItem]) -> list[dict]:
    """JSON-safe copy of items for the revision log: Decimals become strings."""

    def text(value: Decimal | None) -> str | None:
        return None if value is None else str(value)

    return [
        {
            "position_id": item.position_id,
            "asset_class": item.asset_class.value,
            "qty": text(item.qty),
            "price": text(item.price),
            "ccy": item.ccy,
            "fx_rate": text(item.fx_rate),
            "value_ccy": text(item.value_ccy),
            "value_base": text(item.value_base),
            "return_pct": item.return_pct,
            "in_invest_portfolio": item.in_invest_portfolio,
            "price_origin": item.price_origin.value if item.price_origin else None,
            "price_date": item.price_date.isoformat() if item.price_date else None,
        }
        for item in items
    ]


def reopen(session: Session, snapshot_id: int, reason: str) -> None:
    with _transaction(session):
        snapshot = _get_snapshot(session, snapshot_id)
        if snapshot.status != SnapshotStatus.FINAL:
            raise Conflict("Only a final snapshot can be reopened")
        items = list(
            session.scalars(
                select(SnapshotItem)
                .where(SnapshotItem.snapshot_id == snapshot_id)
                .order_by(SnapshotItem.id)
            )
        )
        if any(item.position_id is None for item in items):
            raise Conflict("A per-asset-class legacy snapshot has no positions to edit")
        if _other_draft_exists(session):
            raise Conflict("Another draft exists; finalize or discard it first")
        session.add(
            SnapshotRevision(
                snapshot_id=snapshot_id,
                reason=reason,
                items_before=serialize_items(items),
                finalized_at_before=snapshot.finalized_at,
            )
        )
        snapshot.status = SnapshotStatus.DRAFT
        snapshot.finalized_at = None


# --- FX rates -----------------------------------------------------------------------------


def list_rates(session: Session, date: dt.date) -> list[FxRate]:
    base_ccy = base_currency(session)
    return list(
        session.scalars(
            select(FxRate).where(FxRate.date == date, FxRate.ccy != base_ccy).order_by(FxRate.ccy)
        )
    )


def put_rates(session: Session, date: dt.date, inputs: Sequence[FxRateInput]) -> list[FxRate]:
    """Upsert manual rates and recompute the draft dated `date`, atomically."""
    with _transaction(session):
        base_ccy = base_currency(session)
        codes = [rate.ccy for rate in inputs]
        if len(set(codes)) != len(codes):
            raise ValidationFailed("Each currency may appear only once per request")
        if base_ccy in codes:
            raise ValidationFailed(f"{base_ccy} is the base currency and has no rate")
        known = set(session.scalars(select(Currency.code).where(Currency.code.in_(codes))))
        unknown = sorted(set(codes) - known)
        if unknown:
            raise ValidationFailed(f"Unknown currency {', '.join(unknown)}")
        snapshot = _lock_snapshot_for_rates(session, date)
        _store_rates(
            session, date, {r.ccy: r.rate_to_base for r in inputs}, FxSource.MANUAL, snapshot
        )
    return list_rates(session, date)


def refresh_rates(session: Session, provider: FxRateProvider, date: dt.date) -> list[FxRate]:
    """Replace the rates of every non-base currency with the CBR's (source cbr) and
    recompute the draft on that date. All or nothing: any CBR failure is a 502.

    The CBR is called before the write transaction opens. The final-snapshot check runs first
    without a lock (to skip the network call) and again under the lock.
    """
    base_ccy = base_currency(session)
    status = session.scalar(select(Snapshot.status).where(Snapshot.date == date))
    if status == SnapshotStatus.FINAL:
        raise Conflict(_FINAL_ON_DATE.format(date=date.isoformat()))
    codes = sorted(session.scalars(select(Currency.code).where(Currency.code != base_ccy)))
    try:
        quote = provider.fetch_rates(date, codes)
    except FxProviderError as error:
        raise UpstreamError(str(error)) from error
    if quote.missing:
        raise UpstreamError(f"CBR has no rate for {', '.join(quote.missing)}")
    with _transaction(session):
        snapshot = _lock_snapshot_for_rates(session, date)
        _store_rates(session, date, quote.rates, FxSource.CBR, snapshot)
    return list_rates(session, date)


_FINAL_ON_DATE = "A final snapshot exists on {date}; reopen it before changing rates"


def _lock_snapshot_for_rates(session: Session, date: dt.date) -> Snapshot | None:
    """The snapshot dated `date` (locked), or None. A final one blocks rate changes."""
    snapshot = session.scalar(
        select(Snapshot)
        .where(Snapshot.date == date)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if snapshot is not None and snapshot.status == SnapshotStatus.FINAL:
        raise Conflict(_FINAL_ON_DATE.format(date=date.isoformat()))
    return snapshot


def _store_rates(
    session: Session,
    date: dt.date,
    new_rates: dict[str, Decimal],
    source: FxSource,
    snapshot: Snapshot | None,
) -> None:
    """Upsert rates for the date and, if a draft sits on it, revalue its rows."""
    existing = {
        rate.ccy: rate for rate in session.scalars(select(FxRate).where(FxRate.date == date))
    }
    for ccy, rate_to_base in new_rates.items():
        row = existing.get(ccy)
        if row is None:
            session.add(FxRate(date=date, ccy=ccy, rate_to_base=rate_to_base, source=source))
        else:
            row.rate_to_base = rate_to_base
            row.source = source

    if snapshot is not None:  # a draft: keep its rows in step with the new rates
        for item in session.scalars(
            select(SnapshotItem).where(
                SnapshotItem.snapshot_id == snapshot.id, SnapshotItem.ccy.in_(list(new_rates))
            )
        ):
            item.fx_rate = new_rates[item.ccy]
            item.value_base = value_base_of(item.value_ccy, item.fx_rate, item.return_pct)
            if abs(item.value_base) >= _MAX_VALUE:
                raise ValidationFailed(f"The {item.ccy} rate makes a row too large")
