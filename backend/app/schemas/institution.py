from typing import Annotated

from pydantic import BaseModel, Field

BankName = Annotated[str, Field(min_length=1, max_length=100)]


class InstitutionRename(BaseModel):
    """Rename a bank / broker everywhere: every position whose `institution` equals `from_name`
    (exact match after trimming) gets `to_name` (trimmed). Renaming onto an existing bank merges
    them. 409 when a position would collide with another on (name, institution, ccy); nothing is
    written then. 404 when no position has `from_name`."""

    from_name: BankName
    to_name: BankName


class InstitutionRenameResult(BaseModel):
    updated: int
    """How many positions were renamed (archived ones included)."""
