from typing import Annotated

from fastapi import APIRouter, Path, status

from app.api.deps import PriceLookupsDep
from app.db import SessionDep
from app.schemas.enums import AssetClass
from app.schemas.instrument import (
    InstrumentCreate,
    InstrumentRead,
    InstrumentUpdate,
    PriceSourceSuggestion,
    PriceSourceSuggestionRequest,
)
from app.services import catalog, price_mapping

router = APIRouter(prefix="/instruments", tags=["instruments"])

InstrumentId = Annotated[int, Path(ge=1)]


@router.get("")
def list_instruments(
    session: SessionDep, asset_class: AssetClass | None = None
) -> list[InstrumentRead]:
    return [
        InstrumentRead.model_validate(row) for row in catalog.list_instruments(session, asset_class)
    ]


@router.post("", status_code=status.HTTP_201_CREATED)
def create_instrument(session: SessionDep, payload: InstrumentCreate) -> InstrumentRead:
    return InstrumentRead.model_validate(catalog.create_instrument(session, payload))


@router.post("/price-source-suggestion")
def suggest_price_source(
    payload: PriceSourceSuggestionRequest, lookups: PriceLookupsDep
) -> PriceSourceSuggestion:
    """Where this instrument's price can come from (MOEX / CoinGecko / Yahoo / manual). Read-only:
    nothing is saved. 502 when the lookup source is not answering."""
    return price_mapping.suggest_price_source(payload, lookups)


@router.get("/{instrument_id}")
def get_instrument(session: SessionDep, instrument_id: InstrumentId) -> InstrumentRead:
    return InstrumentRead.model_validate(catalog.get_instrument(session, instrument_id))


@router.patch("/{instrument_id}")
def update_instrument(
    session: SessionDep, instrument_id: InstrumentId, payload: InstrumentUpdate
) -> InstrumentRead:
    """Edit name, ticker/ISIN, currency, price source. 409 on a duplicate (ticker, ccy) or
    (price_source, external_id). See InstrumentUpdate for what a currency change does."""
    return InstrumentRead.model_validate(catalog.update_instrument(session, instrument_id, payload))
