"""Refreshing check-in prices from the price providers (phase 5).

The flow keeps network calls outside any lock: read the draft's rows and the quote cache, ask the
providers for what is missing (no transaction open), then lock the draft and write the rows in one
transaction. Eligibility is decided again under the lock, so a price typed while the providers were
answering is never overwritten.
"""

import dataclasses
import datetime as dt
import logging
from collections.abc import Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.models import Currency, Instrument, InstrumentPrice, Position, Snapshot, SnapshotItem
from app.providers.cbr import moscow_today
from app.providers.prices import (
    BondDates,
    PriceError,
    PriceProvider,
    PriceProviderUnavailable,
    PriceRequest,
    Quote,
)
from app.schemas.enums import PriceOrigin, PriceRefreshStatus, PriceSource, SnapshotStatus
from app.schemas.snapshot import PriceRefreshRow
from app.services import bond_dates
from app.services.catalog import SECURITY_CLASSES
from app.services.checkin import (
    _MAX_VALUE,
    _get_draft,
    _is_reopened,
    _transaction,
    base_currency,
)
from app.services.errors import Conflict, NotFound
from app.services.valuation import value_base_of, value_ccy_of

logger = logging.getLogger(__name__)

_PRICE_SCALE = Decimal("0.00000001")
_FACE_VALUE_SCALE = Decimal("0.0001")

Row = tuple[SnapshotItem, Instrument | None]


def refresh_prices(
    session: Session,
    snapshot_id: int,
    providers: Mapping[PriceSource, PriceProvider],
    position_ids: Sequence[int] | None = None,
) -> list[PriceRefreshRow]:
    """Fill the draft's priced rows from the providers; see PriceRefreshResult for the rules.

    Rows without a price source, and rows typed by hand (unless listed in `position_ids`), are
    skipped. A provider failing makes only its rows `failed`; the rest still update.
    404 unknown snapshot, 409 not a draft. With `position_ids`, only those rows are reported;
    ids that are not priced rows of the snapshot are ignored.

    The bond dates of the covered instruments are updated too (see `bond_dates`), hand-typed
    rows included; that never changes a row's status or fails the refresh.
    """
    explicit = frozenset(position_ids) if position_ids is not None else None

    snapshot = session.get(Snapshot, snapshot_id)
    if snapshot is None:
        raise NotFound(f"Snapshot {snapshot_id} not found")
    if snapshot.status != SnapshotStatus.DRAFT:
        raise Conflict("Snapshot is final; reopen it to edit")
    date = snapshot.date

    # A quote for today, yesterday or a future date can still change (a close not settled or
    # published yet, a source day that differs from the Moscow day): never cached.
    use_cache = date < moscow_today() - dt.timedelta(days=1)
    rows = _load_rows(session, snapshot_id, explicit)
    wanted = _requests(rows, explicit)
    cached = _cached_quotes(session, date, wanted) if use_cache else {}
    base_ccy = base_currency(session)
    known_ccys = set(session.scalars(select(Currency.code)))
    allowed_ccys: dict[int, set[str]] = {}
    for item, instrument in rows:
        if instrument is not None:
            allowed_ccys.setdefault(instrument.id, {base_ccy}).add(item.ccy)
    dated = bond_dates.targets(instrument for _, instrument in rows)
    session.rollback()  # end the read transaction: the network calls below hold no lock

    with ThreadPoolExecutor(max_workers=1) as pool:  # dates alongside the prices
        pending_dates = pool.submit(bond_dates.fetch, providers.get(PriceSource.MOEX), dated)
        fetched = _validated(
            _fetch(providers, date, {i: w for i, w in wanted.items() if i not in cached}),
            allowed_ccys,
            known_ccys,
        )
        found_dates = pending_dates.result()  # never raises
    quotes: dict[int, Quote | PriceError] = {**cached, **fetched}

    with _transaction(session):
        locked = _get_draft(session, snapshot_id)  # lock; 409 if the week was finalized meanwhile
        if locked.date != date:
            raise Conflict("The week's date changed, refresh again")
        if use_cache:
            _store_quotes(session, date, wanted, fetched)
        _store_bond_dates(session, dated, found_dates)
        # The face value follows only the latest check-in draft: a reopened past week (or any
        # week that is not the latest) must not overwrite it.
        update_face_value = not _is_reopened(session, snapshot_id) and (
            session.scalar(select(Snapshot.id).where(Snapshot.date > date).limit(1)) is None
        )
        return [
            _refresh_row(item, instrument, quotes, explicit, base_ccy, update_face_value)
            for item, instrument in _load_rows(session, snapshot_id, explicit)
        ]


def _store_bond_dates(
    session: Session, dated: Mapping[int, str], found: Mapping[str, BondDates]
) -> None:
    """In a savepoint: a failure here must not cost the refreshed prices."""
    try:
        with session.begin_nested():
            bond_dates.apply(session, dated, found)
    except Exception:
        logger.exception("Could not store bond dates")


def _validated(
    fetched: Mapping[int, Quote | PriceError],
    allowed_ccys: Mapping[int, set[str]],
    known_ccys: set[str],
) -> dict[int, Quote | PriceError]:
    """Reject quotes that cannot be stored or used: they become a PriceError for their rows and
    are never cached. Accepted quotes come back with the price rounded to the column scale."""
    return {
        instrument_id: (
            _validate_quote(quote, allowed_ccys.get(instrument_id, set()), known_ccys)
            if isinstance(quote, Quote)
            else quote
        )
        for instrument_id, quote in fetched.items()
    }


def _validate_quote(
    quote: Quote, allowed_ccys: set[str], known_ccys: set[str]
) -> Quote | PriceError:
    if not isinstance(quote.price, Decimal) or not quote.price.is_finite():
        return PriceError("The provider returned an invalid price")
    face = quote.face_value
    if face is not None and (not isinstance(face, Decimal) or not face.is_finite()):
        return PriceError("The provider returned an invalid face value")
    if quote.ccy not in known_ccys:
        return PriceError(f"The provider quoted an unknown currency {quote.ccy}")
    if quote.ccy not in allowed_ccys:
        return PriceError(f"The quote currency {quote.ccy} does not match the row currency")
    try:
        price = quote.price.quantize(_PRICE_SCALE, rounding=ROUND_HALF_UP)
        face = None if face is None else face.quantize(_FACE_VALUE_SCALE, rounding=ROUND_HALF_UP)
    except InvalidOperation:
        return PriceError("The price is out of range")
    if price <= 0:
        return PriceError("The provider returned a non-positive price")
    if price >= _MAX_VALUE or (face is not None and abs(face) >= _MAX_VALUE):
        return PriceError("The price is out of range")
    return dataclasses.replace(quote, price=price, face_value=face)


def _load_rows(session: Session, snapshot_id: int, explicit: frozenset[int] | None) -> list[Row]:
    """The priced rows of the snapshot (all, or the listed positions) with their instruments."""
    query = (
        select(SnapshotItem, Instrument)
        .join(Position, Position.id == SnapshotItem.position_id)
        .outerjoin(Instrument, Instrument.id == Position.instrument_id)
        .where(
            SnapshotItem.snapshot_id == snapshot_id,
            SnapshotItem.asset_class.in_(SECURITY_CLASSES),
        )
        .order_by(SnapshotItem.id)
        .execution_options(populate_existing=True)
    )
    if explicit is not None:
        query = query.where(SnapshotItem.position_id.in_(explicit))
    return [(item, instrument) for item, instrument in session.execute(query)]


def _skip_status(
    item: SnapshotItem, instrument: Instrument | None, explicit: frozenset[int] | None
) -> PriceRefreshStatus | None:
    """no_source / skipped_manual when the row must not be refreshed, else None (eligible)."""
    if instrument is None or instrument.price_source == PriceSource.MANUAL:
        return PriceRefreshStatus.NO_SOURCE
    listed = explicit is not None and item.position_id in explicit
    if item.price_origin == PriceOrigin.MANUAL and not listed:
        return PriceRefreshStatus.SKIPPED_MANUAL
    return None


def _requests(
    rows: Sequence[Row], explicit: frozenset[int] | None
) -> dict[int, tuple[PriceSource, PriceRequest]]:
    """One provider request per eligible instrument (several rows may share an instrument)."""
    wanted: dict[int, tuple[PriceSource, PriceRequest]] = {}
    for item, instrument in rows:
        if instrument is None or _skip_status(item, instrument, explicit) is not None:
            continue
        if instrument.external_id and instrument.id not in wanted:
            wanted[instrument.id] = (
                instrument.price_source,
                PriceRequest(
                    instrument_id=instrument.id,
                    external_id=instrument.external_id,
                    ccy=instrument.ccy,
                    asset_class=instrument.asset_class,
                ),
            )
    return wanted


def _cached_quotes(
    session: Session, date: dt.date, wanted: Mapping[int, tuple[PriceSource, PriceRequest]]
) -> dict[int, Quote]:
    if not wanted:
        return {}
    cached: dict[int, Quote] = {}
    for entry in session.scalars(
        select(InstrumentPrice).where(
            InstrumentPrice.date == date, InstrumentPrice.instrument_id.in_(list(wanted))
        )
    ):
        if entry.source == wanted[entry.instrument_id][0]:
            cached[entry.instrument_id] = Quote(
                price=entry.price,
                ccy=entry.ccy,
                price_date=entry.price_date,
                source=entry.source,
                face_value=entry.face_value,
                at_face_value=entry.at_face_value,
            )
    return cached


def _fetch(
    providers: Mapping[PriceSource, PriceProvider],
    date: dt.date,
    missing: Mapping[int, tuple[PriceSource, PriceRequest]],
) -> dict[int, Quote | PriceError]:
    """Ask each source for its requests, the sources concurrently (one thread per source; each
    provider is still called once, with all its requests). A source that is down or crashes turns
    all its requests into errors; the other sources are unaffected."""
    by_source: dict[PriceSource, list[PriceRequest]] = {}
    for source, request in missing.values():
        by_source.setdefault(source, []).append(request)
    if not by_source:
        return {}
    with ThreadPoolExecutor(max_workers=len(by_source)) as pool:
        futures = [
            pool.submit(_fetch_source, source, providers.get(source), requests, date)
            for source, requests in sorted(by_source.items(), key=lambda pair: pair[0].value)
        ]
        results: dict[int, Quote | PriceError] = {}
        for future in futures:
            results.update(future.result())  # _fetch_source never raises
    return results


def _fetch_source(
    source: PriceSource,
    provider: PriceProvider | None,
    requests: Sequence[PriceRequest],
    date: dt.date,
) -> dict[int, Quote | PriceError]:
    """One source's answers, every request covered; never raises."""
    try:
        if provider is None:
            raise PriceProviderUnavailable(f"No price provider is configured for {source.value}")
        answers = provider.fetch(requests, date)
    except PriceProviderUnavailable as error:
        answers = {r.instrument_id: PriceError(str(error)) for r in requests}
    except Exception as error:  # a provider bug must not turn into a 500 for the others
        logger.exception("Price provider %s failed", source.value)
        message = f"{source.value} provider error: {error}"
        answers = {r.instrument_id: PriceError(message) for r in requests}
    return {
        r.instrument_id: answers.get(
            r.instrument_id, PriceError(f"{source.value} returned no quote")
        )
        for r in requests
    }


def _store_quotes(
    session: Session,
    date: dt.date,
    wanted: Mapping[int, tuple[PriceSource, PriceRequest]],
    fetched: Mapping[int, Quote | PriceError],
) -> None:
    """Cache the quotes that came from a provider (errors are never cached)."""
    for instrument_id, quote in fetched.items():
        if not isinstance(quote, Quote):
            continue
        session.execute(
            insert(InstrumentPrice)
            .values(
                instrument_id=instrument_id,
                date=date,
                source=wanted[instrument_id][0],
                price=quote.price,
                ccy=quote.ccy,
                price_date=quote.price_date,
                face_value=quote.face_value,
                at_face_value=quote.at_face_value,
            )
            .on_conflict_do_nothing(constraint="uq_instrument_prices_key")
        )


def _refresh_row(
    item: SnapshotItem,
    instrument: Instrument | None,
    quotes: Mapping[int, Quote | PriceError],
    explicit: frozenset[int] | None,
    base_ccy: str,
    update_face_value: bool,
) -> PriceRefreshRow:
    assert item.position_id is not None  # _load_rows joins on positions
    source = (
        instrument.price_source
        if instrument is not None and instrument.price_source != PriceSource.MANUAL
        else None
    )

    def report(status: PriceRefreshStatus, message: str | None = None) -> PriceRefreshRow:
        return PriceRefreshRow(
            position_id=item.position_id,
            status=status,
            source=source,
            price=item.price,
            price_date=item.price_date,
            message=message,
        )

    skip = _skip_status(item, instrument, explicit)
    if skip is not None:
        return report(skip)
    assert instrument is not None
    if not instrument.external_id:
        return report(PriceRefreshStatus.FAILED, "The instrument has no external id")
    quote = quotes.get(instrument.id)
    if quote is None:
        return report(PriceRefreshStatus.FAILED, "No quote was fetched for this row; try again")
    if isinstance(quote, PriceError):
        return report(PriceRefreshStatus.FAILED, quote.message)

    if quote.source != instrument.price_source:
        return report(PriceRefreshStatus.FAILED, "The price source changed, refresh again")
    converted = _price_in_row_currency(item, quote, base_ccy)
    if isinstance(converted, PriceError):
        return report(PriceRefreshStatus.FAILED, converted.message)
    price, message = converted

    if item.qty is None:
        return report(PriceRefreshStatus.FAILED, "The row has no quantity")
    value_ccy = value_ccy_of(qty=item.qty, price=price)
    value_base = value_base_of(value_ccy, item.fx_rate, item.return_pct)
    if abs(value_ccy) >= _MAX_VALUE or abs(value_base) >= _MAX_VALUE:
        return report(PriceRefreshStatus.FAILED, "The refreshed value is too large")

    changed = price != item.price
    item.price = price
    item.value_ccy = value_ccy
    item.value_base = value_base
    item.price_origin = (
        PriceOrigin.FACE_VALUE if quote.at_face_value else PriceOrigin(quote.source.value)
    )
    item.price_date = quote.price_date
    if update_face_value:
        _update_face_value(instrument, quote)
    return report(PriceRefreshStatus.UPDATED if changed else PriceRefreshStatus.UNCHANGED, message)


def _price_in_row_currency(
    item: SnapshotItem, quote: Quote, base_ccy: str
) -> tuple[Decimal, str | None] | PriceError:
    """The quote's price in the row's currency, plus a note when it was converted.

    Same currency: as is. A base-currency (RUB) quote for a row in another currency: divided by the
    row's own fx_rate, half-up to 8 places. Anything else is an error. Never a zero price.
    """
    if quote.price <= 0:
        return PriceError("The provider returned a non-positive price")
    message: str | None = None
    try:
        if quote.ccy == item.ccy:
            price = quote.price.quantize(_PRICE_SCALE, rounding=ROUND_HALF_UP)
        elif quote.ccy == base_ccy:
            price = (quote.price / item.fx_rate).quantize(_PRICE_SCALE, rounding=ROUND_HALF_UP)
            message = f"converted from {quote.ccy} at {format(item.fx_rate.normalize(), 'f')}"
        else:
            return PriceError(
                f"The quote currency {quote.ccy} does not match the row currency {item.ccy}"
            )
    except InvalidOperation:
        return PriceError("The price is out of range")
    if price <= 0:
        return PriceError("The price rounds to zero")
    return price, message


def _update_face_value(instrument: Instrument, quote: Quote) -> None:
    """MOEX reports a bond's current face value (it shrinks as the bond amortizes); keep it."""
    if quote.face_value is None or quote.face_value <= 0:
        return
    face_value = quote.face_value.quantize(_FACE_VALUE_SCALE, rounding=ROUND_HALF_UP)
    if face_value != instrument.face_value:
        instrument.face_value = face_value
