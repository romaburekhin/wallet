from fastapi import HTTPException, status


def not_implemented() -> HTTPException:
    """Contract stub: the endpoint shape is fixed, the implementation lands in a later phase."""
    return HTTPException(status_code=status.HTTP_501_NOT_IMPLEMENTED, detail="Not implemented yet")
