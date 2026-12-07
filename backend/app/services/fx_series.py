"""Rate history of one currency at every snapshot date, backfilled from the CBR."""

import datetime as dt
import time
from bisect import bisect_left
from collections.abc import Callable
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.models import Currency, FxRate, Snapshot
from app.providers.cbr import FxProviderError, FxRateProvider, moscow_today
from app.schemas.enums import FxSource
from app.schemas.fx_rate import FxRatePoint
from app.services.checkin import base_currency
from app.services.errors import ValidationFailed

BACKFILL_BUDGET_SECONDS = 15.0


def _stored_rates(session: Session, ccy: str) -> dict[dt.date, tuple[Decimal, FxSource]]:
    """Plain values, so nothing is lazy-loaded after the session is rolled back."""
    rows = session.execute(
        select(FxRate.date, FxRate.rate_to_base, FxRate.source).where(FxRate.ccy == ccy)
    )
    return {date: (rate, source) for date, rate, source in rows}


def _store_rate(session: Session, date: dt.date, ccy: str, rate: Decimal) -> None:
    """One short transaction; a rate that appeared meanwhile wins."""
    session.execute(
        insert(FxRate)
        .values(date=date, ccy=ccy, rate_to_base=rate, source=FxSource.CBR)
        .on_conflict_do_nothing(constraint="uq_fx_rates_date_ccy")
    )
    session.commit()


def rate_series(
    session: Session,
    provider: FxRateProvider,
    ccy: str,
    *,
    today: Callable[[], dt.date] = moscow_today,
    monotonic: Callable[[], float] = time.monotonic,
    budget: float = BACKFILL_BUDGET_SECONDS,
) -> list[FxRatePoint]:
    base_ccy = base_currency(session)
    if ccy == base_ccy:
        raise ValidationFailed(f"{base_ccy} is the base currency and has no rate")
    if session.get(Currency, ccy) is None:
        raise ValidationFailed(f"Unknown currency {ccy}")

    dates = list(session.scalars(select(Snapshot.date).distinct().order_by(Snapshot.date)))
    stored = _stored_rates(session, ccy)
    session.rollback()  # no transaction is open during network calls

    today_date = today()
    deadline = monotonic() + budget
    fetched_any = False
    for date in dates:
        if date in stored or date >= today_date:
            continue
        if monotonic() >= deadline:
            break
        try:
            rate = provider.fetch_rates(date, [ccy]).rates.get(ccy)
        except FxProviderError:
            break  # the CBR is struggling: stop; the rest is retried on the next call
        if rate is None:
            continue
        _store_rate(session, date, ccy, rate)
        fetched_any = True

    if fetched_any:
        stored = _stored_rates(session, ccy)
        session.rollback()

    known = sorted(stored)
    points: list[FxRatePoint] = []
    for date in dates:
        used = date if date in stored else None
        if used is None:
            index = bisect_left(known, date)  # known[index - 1] < date < known[index]
            if index > 0:
                used = known[index - 1]
            elif index < len(known):
                used = known[index]
        if used is None:
            continue  # the currency has no rate at all
        rate, source = stored[used]
        points.append(FxRatePoint(date=date, rate_to_base=rate, rate_date=used, source=source))
    return points
