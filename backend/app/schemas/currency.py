from pydantic import BaseModel

from app.schemas.common import CurrencyCode


class CurrencyRead(BaseModel):
    code: CurrencyCode
    name: str
    is_base: bool
