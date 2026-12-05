"""Stable service failures safe to expose through the public API."""


class DomainError(Exception):
    """Carry a stable API error without persisting provider bodies or secrets."""

    def __init__(self, status: int, code: str, message: str, retryable=False, retry_after=None):
        self.status, self.code, self.message = status, code, message
        self.retryable, self.retry_after = retryable, retry_after
