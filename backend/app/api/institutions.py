from fastapi import APIRouter

from app.db import SessionDep
from app.schemas.institution import InstitutionRename, InstitutionRenameResult
from app.services import catalog

router = APIRouter(prefix="/institutions", tags=["institutions"])


@router.post("/rename")
def rename_institution(session: SessionDep, payload: InstitutionRename) -> InstitutionRenameResult:
    """Rename (or merge) a bank across all positions. 404 unknown bank, 409 on a collision."""
    return catalog.rename_institution(session, payload)
