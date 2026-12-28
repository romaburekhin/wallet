"""Bond maturity, put and call dates: the next key date and taking the dates from MOEX.

Dates are current facts about a bond, not about a week: they are written whatever the date of the
snapshot being refreshed. Nothing here may fail a price refresh.
"""

import datetime as dt
import logging
from collections.abc import Iterable, Mapping
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Instrument
from app.providers.cbr import moscow_today
from app.providers.prices import BondDateProvider, BondDates
from app.schemas.enums import AssetClass, BondDateKind, PriceSource
from app.schemas.instrument import InstrumentRead

logger = logging.getLogger(__name__)


def next_key_date(
    maturity: dt.date | None, put: dt.date | None, call: dt.date | None, today: dt.date
) -> tuple[dt.date | None, BondDateKind | None]:
    """The earliest of the three dates that is `today` or later (on equal dates maturity wins,
    then put); else a past maturity (the bond is redeemed); else nothing."""
    by_priority = (
        (maturity, BondDateKind.MATURITY),
        (put, BondDateKind.PUT),
        (call, BondDateKind.CALL),
    )
    ahead = [(day, kind) for day, kind in by_priority if day is not None and day >= today]
    if ahead:
        return min(ahead, key=lambda pair: pair[0])  # ties keep the priority order
    if maturity is not None:
        return maturity, BondDateKind.MATURITY
    return None, None


def instrument_read(instrument: Instrument) -> InstrumentRead:
    """The API view of an instrument, with the computed next key date."""
    day, kind = next_key_date(
        instrument.maturity_date, instrument.put_date, instrument.call_date, moscow_today()
    )
    return InstrumentRead.model_validate(instrument).model_copy(
        update={"next_date": day, "next_date_kind": kind}
    )


def drop_foreign_dates(instrument: Instrument, old_source: PriceSource, old_id: str | None) -> None:
    """Clear fetched dates after an instrument was pointed at another security: a different
    external id, or a different automatic source. Going manual is not that (the security is the
    same, and MOEX no longer returns a redeemed bond), and hand-typed dates are never touched."""
    source, new_id = instrument.price_source, instrument.external_id
    if instrument.dates_manual or source == PriceSource.MANUAL:
        return
    other_id = old_id is not None and new_id is not None and new_id != old_id
    other_source = old_source not in (PriceSource.MANUAL, source)
    if other_id or other_source:
        instrument.maturity_date = instrument.put_date = instrument.call_date = None


def _takes_dates(instrument: Instrument) -> bool:
    return (
        instrument.asset_class == AssetClass.BOND
        and instrument.price_source == PriceSource.MOEX
        and bool(instrument.external_id)
        and not instrument.dates_manual
    )


def targets(instruments: Iterable[Instrument | None]) -> dict[int, str]:
    """instrument id -> MOEX SECID, for the instruments that take their dates from MOEX."""
    return {
        instrument.id: instrument.external_id
        for instrument in instruments
        if instrument is not None and _takes_dates(instrument)
    }


def _usable(value: object) -> bool:
    return isinstance(value, BondDates) and all(
        day is None or type(day) is dt.date for day in (value.maturity, value.put, value.call)
    )


def fetch(provider: object, wanted: Mapping[int, str]) -> dict[str, BondDates]:
    """What the source says about the wanted SECIDs. Never raises: a failure is logged and
    gives nothing, so the stored dates stay."""
    if not wanted or not isinstance(provider, BondDateProvider):
        return {}
    try:
        answers = provider.fetch_bond_dates(sorted(set(wanted.values())))
        return {secid: value for secid, value in answers.items() if _usable(value)}
    except Exception:
        logger.exception("Could not fetch bond dates")
        return {}


def apply(session: Session, wanted: Mapping[int, str], found: Mapping[str, BondDates]) -> int:
    """Write the fetched dates inside the caller's transaction and return how many instruments
    changed. The instrument rows are locked and checked again: a date typed, or an instrument
    pointed elsewhere, while the source was answering is left alone. All three dates are
    replaced, nulls included."""
    ids = [instrument_id for instrument_id, secid in wanted.items() if secid in found]
    if not ids:
        return 0
    changed = 0
    query = (
        select(Instrument)
        .where(Instrument.id.in_(ids))
        .order_by(Instrument.id)
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    )
    for instrument in session.scalars(query):
        if not _takes_dates(instrument) or instrument.external_id != wanted[instrument.id]:
            continue
        new = found[instrument.external_id]
        old = (instrument.maturity_date, instrument.put_date, instrument.call_date)
        if old != (new.maturity, new.put, new.call):
            instrument.maturity_date = new.maturity
            instrument.put_date = new.put
            instrument.call_date = new.call
            changed += 1
    session.flush()
    return changed


@dataclass(frozen=True)
class BackfillCounts:
    eligible: int
    returned: int
    changed: int


def refresh_all(session: Session, provider: BondDateProvider) -> BackfillCounts:
    """Take the dates of every eligible instrument in the database and commit."""
    wanted = targets(
        session.scalars(select(Instrument).where(Instrument.asset_class == AssetClass.BOND))
    )
    session.rollback()  # no transaction is open while the source answers
    found = fetch(provider, wanted)
    changed = apply(session, wanted, found)
    session.commit()
    returned = sum(1 for secid in wanted.values() if secid in found)
    return BackfillCounts(eligible=len(wanted), returned=returned, changed=changed)
