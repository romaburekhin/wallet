import datetime as dt
from typing import Annotated

from fastapi import APIRouter, Body, Path

from app.api.deps import FxProviderDep
from app.db import SessionDep
from app.schemas.common import CurrencyCode
from app.schemas.fx_rate import FxRateInput, FxRatePoint, FxRateRead
from app.services import checkin, fx_series

router = APIRouter(prefix="/fx-rates", tags=["fx-rates"])


@router.get("")
def list_fx_rates(session: SessionDep, date: dt.date) -> list[FxRateRead]:
    """Rates stored for exactly this date (the base currency is implicit and not listed)."""
    return [FxRateRead.model_validate(rate) for rate in checkin.list_rates(session, date)]


@router.get("/series")
def fx_rate_series(
    session: SessionDep, provider: FxProviderDep, ccy: CurrencyCode
) -> list[FxRatePoint]:
    """One rate of `ccy` for every snapshot date (final and draft), oldest first, so the
    dashboard can show values in that currency.

    Dates without a stored rate are backfilled from the CBR and stored (source cbr). The
    backfill has a total time budget and stops at the first CBR failure; dates it didn't
    reach are retried on the next call. A date still without a rate uses the nearest earlier
    stored rate, else the nearest later one, and is not stored: its `rate_date` then differs
    from `date` (an approximate point). Empty list if the currency has no rate at all.
    422 for the base currency or an unknown currency.
    """
    return fx_series.rate_series(session, provider, ccy)


@router.put("/{date}")
def put_fx_rates(
    session: SessionDep,
    date: Annotated[dt.date, Path()],
    rates: Annotated[list[FxRateInput], Body(min_length=1)],
) -> list[FxRateRead]:
    """Upsert manual rates for a date and recompute value_base of the draft on that date.

    422 for the base currency. 409 if a final snapshot exists on that date (its items keep
    their own copy of the rate; reopen it first).
    """
    return [FxRateRead.model_validate(rate) for rate in checkin.put_rates(session, date, rates)]


@router.post("/{date}/refresh")
def refresh_fx_rates(
    session: SessionDep, provider: FxProviderDep, date: Annotated[dt.date, Path()]
) -> list[FxRateRead]:
    """Fetch the official CBR rates for this date for every non-base currency, overwrite the
    stored rates (source cbr), recompute the draft on that date, and return all rates for
    the date. All or nothing: 502 if the CBR is unreachable or lacks one of our currencies.
    409 if a final snapshot exists on that date.
    """
    rates = checkin.refresh_rates(session, provider, date)
    return [FxRateRead.model_validate(rate) for rate in rates]
