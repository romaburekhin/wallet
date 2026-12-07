from fastapi import APIRouter, FastAPI, Request, status
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute

from app.api import (
    app_state,
    currencies,
    fx_rates,
    health,
    history,
    institutions,
    instruments,
    interest,
    plans,
    positions,
    snapshots,
)
from app.services.errors import Conflict, DomainError, NotFound, UpstreamError, ValidationFailed
from app.services.fx import MissingFxRate


def _operation_id(route: APIRoute) -> str:
    # Clean operationIds ("list_positions") make the generated TS client readable.
    return route.name


app = FastAPI(title="Wallet API", version="0.1.0", generate_unique_id_function=_operation_id)

_STATUS_BY_ERROR: dict[type[Exception], int] = {
    NotFound: status.HTTP_404_NOT_FOUND,
    Conflict: status.HTTP_409_CONFLICT,
    ValidationFailed: 422,
    UpstreamError: status.HTTP_502_BAD_GATEWAY,
    MissingFxRate: 422,
}


@app.exception_handler(DomainError)
@app.exception_handler(MissingFxRate)
async def _domain_error_handler(_request: Request, error: Exception) -> JSONResponse:
    code = next(_STATUS_BY_ERROR[cls] for cls in type(error).__mro__ if cls in _STATUS_BY_ERROR)
    return JSONResponse(status_code=code, content={"detail": str(error)})


api = APIRouter(prefix="/api")
for module in (
    health,
    currencies,
    instruments,
    positions,
    snapshots,
    fx_rates,
    history,
    plans,
    interest,
    institutions,
    app_state,
):
    api.include_router(module.router)
app.include_router(api)
