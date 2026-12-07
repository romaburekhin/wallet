class DomainError(Exception):
    """Base class for errors the API maps to HTTP status codes (see `app.main`)."""


class NotFound(DomainError):
    """-> 404"""


class Conflict(DomainError):
    """-> 409"""


class ValidationFailed(DomainError):
    """-> 422"""


class UpstreamError(DomainError):
    """-> 502: an external service (the CBR) failed or lacks what we need."""
