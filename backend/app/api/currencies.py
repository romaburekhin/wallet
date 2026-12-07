from fastapi import APIRouter

from app.db import SessionDep
from app.schemas.currency import CurrencyRead
from app.services import catalog

router = APIRouter(prefix="/currencies", tags=["currencies"])


@router.get("")
def list_currencies(session: SessionDep) -> list[CurrencyRead]:
    return [
        CurrencyRead(code=row.code, name=row.name, is_base=row.is_base)
        for row in catalog.list_currencies(session)
    ]
