import datetime as dt
from typing import Annotated

from fastapi import APIRouter, Query, status

from app.db import SessionDep
from app.schemas.common import CurrencyCode
from app.schemas.interest import (
    IncomeCategoryCreate,
    IncomeCategoryRead,
    InterestEntryRead,
    InterestEntryWrite,
    SuggestedRate,
)
from app.schemas.plan import Month, Year
from app.services import interest
from app.services.errors import NotFound

router = APIRouter(tags=["interest"])


@router.get("/income-categories")
def list_income_categories(session: SessionDep) -> list[IncomeCategoryRead]:
    """All income categories, by name."""
    return interest.list_categories(session)


@router.post("/income-categories", status_code=status.HTTP_201_CREATED)
def create_income_category(body: IncomeCategoryCreate, session: SessionDep) -> IncomeCategoryRead:
    """409 when the name exists (case-insensitive); 422 when the currency is unknown."""
    return interest.create_category(session, body)


@router.get("/interest-entries")
def list_interest_entries(
    session: SessionDep,
    year: Annotated[Year, Query()],
    month: Annotated[Month | None, Query()] = None,
) -> list[InterestEntryRead]:
    """Entries dated in the year (and month, when given), by date then id."""
    return interest.list_entries(session, year, month)


@router.get("/interest-entries/suggested-rate")
def get_suggested_rate(
    session: SessionDep,
    ccy: Annotated[CurrencyCode, Query()],
    date: Annotated[dt.date, Query()],
) -> SuggestedRate:
    """The rate to prefill for a new entry. 404 when nothing is found; 422 for the base currency."""
    found = interest.suggested_rate(session, ccy, date)
    if found is None:
        raise NotFound(f"No rate found for {ccy} on or around {date}")
    return found


@router.post("/interest-entries", status_code=status.HTTP_201_CREATED)
def create_interest_entry(body: InterestEntryWrite, session: SessionDep) -> InterestEntryRead:
    """422 per InterestEntryWrite."""
    return interest.create_entry(session, body)


@router.put("/interest-entries/{entry_id}")
def update_interest_entry(
    entry_id: int, body: InterestEntryWrite, session: SessionDep
) -> InterestEntryRead:
    """Full replace. 404 unknown id; 422 per InterestEntryWrite."""
    return interest.update_entry(session, entry_id, body)


@router.delete("/interest-entries/{entry_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_interest_entry(entry_id: int, session: SessionDep) -> None:
    """404 unknown id."""
    interest.delete_entry(session, entry_id)
