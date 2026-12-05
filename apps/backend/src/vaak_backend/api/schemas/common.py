"""Shared camelCase transport naming and stable, secret-free error envelopes."""

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel


class APIModel(BaseModel):
    """Preserve the desktop wire contract while Python attributes use snake_case."""

    model_config = ConfigDict(alias_generator=to_camel, extra="forbid")


class ErrorDetail(APIModel):
    """Expose only stable failure metadata and a correlation ID."""

    code: str
    message: str
    request_id: str
    retryable: bool


class ErrorResponse(APIModel):
    """Keep all public failures inside one sanitized envelope."""

    error: ErrorDetail


# Framework validation is sanitized by the same handler as service errors.
ERROR_RESPONSES = {
    code: {"model": ErrorResponse}
    for code in (400, 401, 402, 404, 409, 413, 415, 422, 429, 502, 503)
}
