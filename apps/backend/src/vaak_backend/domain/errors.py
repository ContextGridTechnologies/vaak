"""Stable service failures safe to expose through the public API."""


class DomainError(Exception):
    """Carry a stable API error without persisting provider bodies or secrets."""

    def __init__(self, status: int, code: str, message: str, retryable=False, retry_after=None):
        self.status, self.code, self.message = status, code, message
        self.retryable, self.retry_after = retryable, retry_after


class InvalidSessionError(DomainError):
    """Keep the rejection reason internal and the client error uniform."""

    def __init__(self, stage: str, reason: str):
        super().__init__(401, "invalid_session", "Session expired or was revoked")
        self.stage, self.reason = stage, reason
