from fastapi import APIRouter, Response, status

from app.db import SessionDep
from app.schemas.app_state import AppStateRead
from app.services import app_state

router = APIRouter(tags=["app-state"])


@router.get("/app-state")
def get_app_state(session: SessionDep) -> AppStateRead:
    """The database's data mode: `demo` shows the "Remove demo data" banner."""
    return app_state.get_state(session)


@router.delete(
    "/demo",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={409: {"description": "The database is not in demo mode"}},
)
def remove_demo(session: SessionDep) -> Response:
    """Deletes all data and leaves demo mode for good. Only in mode `demo`; otherwise 409."""
    app_state.remove_demo(session)
    session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
