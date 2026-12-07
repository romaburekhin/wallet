from typing import Annotated

from fastapi import APIRouter, Path, status

from app.db import SessionDep
from app.schemas.enums import AssetClass
from app.schemas.position import PositionCreate, PositionRead, PositionUpdate
from app.services import catalog

router = APIRouter(prefix="/positions", tags=["positions"])

PositionId = Annotated[int, Path(ge=1)]


@router.get("")
def list_positions(
    session: SessionDep, asset_class: AssetClass | None = None, include_archived: bool = False
) -> list[PositionRead]:
    return [
        PositionRead.model_validate(row)
        for row in catalog.list_positions(session, asset_class, include_archived)
    ]


@router.post("", status_code=status.HTTP_201_CREATED)
def create_position(session: SessionDep, payload: PositionCreate) -> PositionRead:
    return PositionRead.model_validate(catalog.create_position(session, payload))


@router.get("/{position_id}")
def get_position(session: SessionDep, position_id: PositionId) -> PositionRead:
    return PositionRead.model_validate(catalog.get_position(session, position_id))


@router.patch("/{position_id}")
def update_position(
    session: SessionDep, position_id: PositionId, payload: PositionUpdate
) -> PositionRead:
    """Archive a position with `{"is_active": false}`; positions are never hard-deleted."""
    return PositionRead.model_validate(catalog.update_position(session, position_id, payload))
