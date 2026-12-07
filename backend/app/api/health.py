from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import text

from app.db import SessionDep

router = APIRouter(prefix="/health", tags=["health"])


class Health(BaseModel):
    status: str


@router.get("")
def health() -> Health:
    return Health(status="ok")


@router.get("/db")
def health_db(session: SessionDep) -> Health:
    session.execute(text("SELECT 1"))
    return Health(status="ok")
