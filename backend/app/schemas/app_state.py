import datetime as dt

from pydantic import BaseModel

from app.schemas.enums import DataMode


class AppStateRead(BaseModel):
    data_mode: DataMode
    demo_seeded_at: dt.datetime | None
