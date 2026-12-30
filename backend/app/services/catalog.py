"""Currencies, instruments and positions: validation and persistence."""

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import (
    Currency,
    Instrument,
    InstrumentPrice,
    Position,
    Snapshot,
    SnapshotItem,
    SnapshotRevision,
)
from app.schemas.enums import AssetClass, PriceSource
from app.schemas.institution import InstitutionRename, InstitutionRenameResult
from app.schemas.instrument import InstrumentCreate, InstrumentUpdate
from app.schemas.position import PositionCreate, PositionUpdate
from app.services.bond_dates import drop_foreign_dates
from app.services.errors import Conflict, NotFound, ValidationFailed
from app.services.revalue import lock_open_draft, revalue_draft_rows, set_row_share

SECURITY_CLASSES = frozenset(
    {AssetClass.SHARE, AssetClass.BOND, AssetClass.FUND, AssetClass.CRYPTO}
)


def default_in_invest_portfolio(asset_class: AssetClass, ccy: str) -> bool:
    """Single source of truth for the invest-portfolio default: all bonds, plus deposits and
    shares in RUB (PLAN section 4 and the product decision on bonds)."""
    if asset_class == AssetClass.BOND:
        return True
    return asset_class in (AssetClass.DEPOSIT, AssetClass.SHARE) and ccy == "RUB"


# Postgres SQLSTATE codes
_UNIQUE_VIOLATION = "23505"
_FK_VIOLATION = "23503"
_CHECK_VIOLATION = "23514"


def _raise_for_integrity_error(error: IntegrityError, what: str) -> None:
    code = getattr(error.orig, "sqlstate", None)
    if code == _UNIQUE_VIOLATION:
        raise Conflict(f"{what} already exists") from error
    if code in (_FK_VIOLATION, _CHECK_VIOLATION):
        raise ValidationFailed(f"{what} violates a database constraint") from error
    raise error


def _require_currency(session: Session, code: str) -> None:
    if session.get(Currency, code) is None:
        raise ValidationFailed(f"Unknown currency {code}")


# --- currencies ---------------------------------------------------------------------------


def list_currencies(session: Session) -> list[Currency]:
    return list(session.scalars(select(Currency).order_by(Currency.is_base.desc(), Currency.code)))


# --- instruments --------------------------------------------------------------------------


def list_instruments(session: Session, asset_class: AssetClass | None) -> list[Instrument]:
    query = select(Instrument).order_by(Instrument.asset_class, Instrument.ticker, Instrument.ccy)
    if asset_class is not None:
        query = query.where(Instrument.asset_class == asset_class)
    return list(session.scalars(query))


_DATE_FIELDS = ("maturity_date", "put_date", "call_date")


def get_instrument(session: Session, instrument_id: int, *, lock: bool = False) -> Instrument:
    instrument = session.get(Instrument, instrument_id, with_for_update=lock or None)
    if instrument is None:
        raise NotFound(f"Instrument {instrument_id} not found")
    return instrument


def _require_external_id(price_source: PriceSource, external_id: str | None) -> None:
    """A non-manual price source needs an external id (checked on the resulting state)."""
    if price_source != PriceSource.MANUAL and not (external_id or "").strip():
        raise ValidationFailed(f"external_id is required when price_source is {price_source.value}")


def create_instrument(session: Session, payload: InstrumentCreate) -> Instrument:
    if payload.asset_class not in SECURITY_CLASSES:
        raise ValidationFailed("Instruments are only share, bond, fund or crypto")
    _require_currency(session, payload.ccy)
    _require_external_id(payload.price_source, payload.external_id)
    instrument = Instrument(
        **payload.model_dump() | {"external_id": (payload.external_id or "").strip() or None}
    )
    session.add(instrument)
    try:
        session.commit()
    except IntegrityError as error:
        session.rollback()
        _raise_for_integrity_error(error, "Instrument")
    session.refresh(instrument)
    return instrument


def update_instrument(
    session: Session, instrument_id: int, payload: InstrumentUpdate
) -> Instrument:
    """Partial update. A currency change carries over to every position on the instrument
    and to their rows in the open check-in draft; all of it commits or none of it does."""
    # A currency change revalues draft rows: the week is locked first, as everywhere.
    if "ccy" in payload.model_fields_set:
        lock_open_draft(session)
    # Locked: a price refresh may be writing this instrument's bond dates. A plain FOR UPDATE,
    # as columns of unique constraints may change: upgrading a weaker lock later can deadlock
    # with a refresh that holds KEY SHARE (its quote cache insert). Taken before the positions.
    instrument = get_instrument(session, instrument_id, lock=True)
    changes = payload.model_dump(exclude_unset=True)
    if "external_id" in changes:
        changes["external_id"] = (changes["external_id"] or "").strip() or None
    for field in ("name", "ticker", "ccy", "price_source", "dates_manual"):
        if field in changes and changes[field] is None:
            raise ValidationFailed(f"{field} cannot be null")
    if "ccy" in changes:
        _require_currency(session, changes["ccy"])
    sent_dates = [field for field in _DATE_FIELDS if field in changes]
    if instrument.asset_class != AssetClass.BOND and any(changes[f] for f in sent_dates):
        raise ValidationFailed("Only bonds have maturity, put and call dates")
    if sent_dates:
        changes.setdefault("dates_manual", True)
    old_ccy = instrument.ccy
    old_key = (instrument.price_source, instrument.external_id)
    try:
        for field, value in changes.items():
            setattr(instrument, field, value)
        _require_external_id(instrument.price_source, instrument.external_id)
        if not sent_dates:
            drop_foreign_dates(instrument, *old_key)
        if (instrument.price_source, instrument.external_id) != old_key or (
            instrument.ccy != old_ccy
        ):
            # Cached quotes belong to the old source, id and currency.
            session.execute(
                delete(InstrumentPrice).where(InstrumentPrice.instrument_id == instrument.id)
            )
        if instrument.ccy != old_ccy:
            positions = list(
                session.scalars(select(Position).where(Position.instrument_id == instrument.id))
            )
            for position in positions:
                position.ccy = instrument.ccy
            session.flush()
            revalue_draft_rows(session, positions)
        session.commit()
    except IntegrityError as error:
        session.rollback()
        _raise_for_integrity_error(error, "Instrument or position")
    except BaseException:
        session.rollback()
        raise
    session.refresh(instrument)
    return instrument


# --- positions ----------------------------------------------------------------------------


def list_positions(
    session: Session, asset_class: AssetClass | None, include_archived: bool
) -> list[Position]:
    query = select(Position).order_by(Position.asset_class, Position.name, Position.id)
    if asset_class is not None:
        query = query.where(Position.asset_class == asset_class)
    if not include_archived:
        query = query.where(Position.is_active.is_(True))
    return list(session.scalars(query))


def get_position(session: Session, position_id: int, *, lock: bool = False) -> Position:
    """With `lock`, the row is locked FOR UPDATE and re-read."""
    position = session.get(
        Position, position_id, with_for_update=lock or None, populate_existing=lock
    )
    if position is None:
        raise NotFound(f"Position {position_id} not found")
    return position


def _validate_position(session: Session, position: Position) -> None:
    """Instrument is required for securities and forbidden otherwise, and must match."""
    if position.asset_class in SECURITY_CLASSES:
        if position.instrument_id is None:
            raise ValidationFailed(f"instrument_id is required for {position.asset_class.value}")
        instrument = session.get(Instrument, position.instrument_id)
        if instrument is None:
            raise ValidationFailed(f"Instrument {position.instrument_id} does not exist")
        if instrument.asset_class != position.asset_class:
            raise ValidationFailed("Position and instrument asset classes differ")
        if instrument.ccy != position.ccy:
            raise ValidationFailed("Position and instrument currencies differ")
    elif position.instrument_id is not None:
        raise ValidationFailed(f"instrument_id must be empty for {position.asset_class.value}")


_MATURITY_NOT_DEPOSIT = "Only deposits have a maturity date"
_SHARE_NOT_RECEIVABLE = "Only receivables have a chance of return below 100"


def create_position(session: Session, payload: PositionCreate) -> Position:
    _require_currency(session, payload.ccy)
    if payload.asset_class != AssetClass.DEPOSIT and payload.maturity_date is not None:
        raise ValidationFailed(_MATURITY_NOT_DEPOSIT)
    if payload.asset_class != AssetClass.RECEIVABLE and payload.return_pct != 100:
        raise ValidationFailed(_SHARE_NOT_RECEIVABLE)
    data = payload.model_dump()
    if payload.in_invest_portfolio is None:
        data["in_invest_portfolio"] = default_in_invest_portfolio(payload.asset_class, payload.ccy)
    position = Position(**data)
    _validate_position(session, position)
    session.add(position)
    try:
        session.commit()
    except IntegrityError as error:
        session.rollback()
        _raise_for_integrity_error(error, "Position")
    session.refresh(position)
    return position


_ROW_FIELDS = frozenset({"asset_class", "ccy", "in_invest_portfolio", "return_pct"})
"""The position fields whose change may reach a row of the open draft."""


def _draft_row(session: Session, draft: Snapshot, position_id: int) -> SnapshotItem | None:
    return session.scalar(
        select(SnapshotItem)
        .where(SnapshotItem.snapshot_id == draft.id, SnapshotItem.position_id == position_id)
        .execution_options(populate_existing=True)
    )


def _is_reopened(session: Session, draft: Snapshot) -> bool:
    revision = select(SnapshotRevision.id).where(SnapshotRevision.snapshot_id == draft.id)
    return session.scalar(revision.limit(1)) is not None


def _sync_checkin_row_class(session: Session, position: Position, item: SnapshotItem) -> None:
    """After a class change, move a check-in draft's row to the position's class when that is
    safe: same class kind as the row (balance <-> balance or security <-> security) and the
    liability sign rule still holds. A row that has the position's class also takes its return
    share and is revalued. Otherwise the row stays as it is and the next upsert re-validates it.
    Not for reopened weeks, which keep their classes and shares."""
    new_class = position.asset_class
    if item.asset_class != new_class:
        if (item.asset_class in SECURITY_CLASSES) != (new_class in SECURITY_CLASSES):
            return
        if new_class == AssetClass.LIABILITY and item.value_ccy > 0:
            return
        item.asset_class = new_class
    set_row_share(session, item, position.return_pct)


def update_position(session: Session, position_id: int, payload: PositionUpdate) -> Position:
    changes = payload.model_dump(exclude_unset=True)
    # Lock order: the draft week, then the position (see `lock_open_draft`).
    draft = lock_open_draft(session) if _ROW_FIELDS & changes.keys() else None
    position = get_position(session, position_id, lock=True)
    for field in ("name", "is_active", "in_invest_portfolio", "return_pct"):
        if field in changes and changes[field] is None:
            raise ValidationFailed(f"{field} cannot be null")
    if "ccy" in changes:
        if changes["ccy"] is None:
            raise ValidationFailed("ccy cannot be null")
        _require_currency(session, changes["ccy"])
    if changes.get("asset_class", position.asset_class) != AssetClass.DEPOSIT:
        if changes.get("maturity_date") is not None:
            raise ValidationFailed(_MATURITY_NOT_DEPOSIT)
        changes["maturity_date"] = None  # a reclassified deposit loses its date
    write_share = "return_pct" in changes
    if changes.get("asset_class", position.asset_class) != AssetClass.RECEIVABLE:
        if changes.get("return_pct", 100) != 100:
            raise ValidationFailed(_SHARE_NOT_RECEIVABLE)
        changes["return_pct"] = 100  # a reclassified receivable counts in full again
        # A row that stays a receivable (other kind, liability sign, reopened week) keeps
        # its share: the 100 is about the position's new class.
        write_share = False
    old_ccy = position.ccy
    for field, value in changes.items():
        setattr(position, field, value)
    try:
        if position.ccy != old_ccy and position.asset_class in SECURITY_CLASSES:
            # A security takes its currency from the instrument: the new ccy is only
            # acceptable when it already equals the (possibly newly assigned) instrument's.
            instrument = (
                session.get(Instrument, position.instrument_id)
                if position.instrument_id is not None
                else None
            )
            if instrument is None or instrument.ccy != position.ccy:
                raise ValidationFailed(
                    f"The currency of a {position.asset_class.value} comes from its instrument: "
                    "change the instrument's currency instead"
                )
        _validate_position(session, position)
        item = None if draft is None else _draft_row(session, draft, position.id)
        if item is not None:
            if "asset_class" in changes and not _is_reopened(session, draft):
                _sync_checkin_row_class(session, position, item)
            # A reopened week takes these two as well; final weeks keep theirs.
            if write_share and item.asset_class == AssetClass.RECEIVABLE:
                set_row_share(session, item, position.return_pct)
            if "in_invest_portfolio" in changes:
                item.in_invest_portfolio = position.in_invest_portfolio
        if position.ccy != old_ccy:
            revalue_draft_rows(session, [position])
        session.commit()
    except IntegrityError as error:
        session.rollback()
        _raise_for_integrity_error(error, "Position")
    except BaseException:
        session.rollback()
        raise
    session.refresh(position)
    return position


def rename_institution(session: Session, payload: InstitutionRename) -> InstitutionRenameResult:
    """Rename or merge a bank across all positions (archived too), in one transaction."""
    from_name = payload.from_name.strip()
    to_name = payload.to_name.strip()
    if not from_name or not to_name:
        raise ValidationFailed("Bank names cannot be blank")
    moving = list(
        session.scalars(
            select(Position)
            .where(func.trim(Position.institution) == from_name)
            .order_by(Position.id)
        )
    )
    if not moving:
        raise NotFound(f"No position at {from_name}")
    if from_name == to_name:
        return InstitutionRenameResult(updated=0)
    taken = {
        (position.name, position.ccy): position
        for position in session.scalars(
            select(Position).where(func.trim(Position.institution) == to_name)
        )
    }
    for position in moving:
        clash = taken.get((position.name, position.ccy))
        if clash is not None:
            raise Conflict(
                f"Position {position.name} ({position.ccy}) already exists at {to_name} "
                f"(position {clash.id}); rename or archive one of them first"
            )
    try:
        for position in moving:
            position.institution = to_name
        session.commit()
    except IntegrityError as error:
        session.rollback()
        _raise_for_integrity_error(error, "Position")
    return InstitutionRenameResult(updated=len(moving))
