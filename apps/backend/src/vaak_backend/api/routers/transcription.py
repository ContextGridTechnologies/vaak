"""Authenticated PCM and WAV transport and cached transcription responses.

Auth dependencies run before reading the body. Only transport validation lives
here; request admission, dispatch and credit settlement belong to the service.
"""

import uuid

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from vaak_backend.domain.errors import DomainError
from vaak_backend.domain.policy import MAX_AUDIO_BYTES

from ..dependencies import AccountDep, TranscriptionDep
from ..schemas.common import ERROR_RESPONSES
from ..schemas.transcription import Processing, TranscriptionResult

router = APIRouter(prefix="/v1/transcriptions", tags=["Transcription"], responses=ERROR_RESPONSES)
RESULT_RESPONSES = {
    202: {"model": Processing, "headers": {"Retry-After": {"schema": {"type": "string"}}}}
}


def transcription_response(payload):
    """Render the service's processing result as HTTP 202 with a polling hint."""
    if payload.get("status") == "processing":
        return JSONResponse(status_code=202, content=payload, headers={"Retry-After": "2"})
    return payload


@router.get("/{request_id}", response_model=TranscriptionResult, responses=RESULT_RESPONSES)
async def transcription_status(request_id: uuid.UUID, user: AccountDep, service: TranscriptionDep):
    """Poll an owner-scoped request using its public idempotency UUID."""
    return transcription_response(await service.status(user["id"], request_id))


@router.post(
    "",
    response_model=TranscriptionResult,
    responses=RESULT_RESPONSES,
    openapi_extra={
        "parameters": [
            {
                "name": "Idempotency-Key",
                "in": "header",
                "required": True,
                "description": "Reuse this UUID only for the same audio and language; retries do not redispatch.",
                "schema": {"type": "string", "format": "uuid"},
            }
        ],
        "requestBody": {
            "required": True,
            "content": {"audio/wav": {"schema": {"type": "string", "format": "binary"}}},
        },
    },
)
async def transcribe(
    request: Request, user: AccountDep, service: TranscriptionDep, language: str = "auto"
):
    """Validate the authenticated upload before a single billable dispatch."""
    service.check_enabled(user["id"])
    key = upload_key(request, language, "audio/wav")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_AUDIO_BYTES:
            raise DomainError(413, "audio_too_large", "Audio exceeds 10 MiB")
        body.extend(chunk)
    return transcription_response(await service.transcribe(user["id"], key, bytes(body), language))


@router.post(
    "/live",
    response_model=TranscriptionResult,
    responses={**RESULT_RESPONSES, 408: ERROR_RESPONSES[400]},
    openapi_extra={
        "parameters": [
            {
                "name": "Idempotency-Key",
                "in": "header",
                "required": True,
                "description": "One UUID per capture. Check its status to recover a lost response.",
                "schema": {"type": "string", "format": "uuid"},
            }
        ],
        "requestBody": {
            "required": True,
            "content": {
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}}
            },
        },
    },
)
async def transcribe_live(
    request: Request, user: AccountDep, service: TranscriptionDep, language: str = "auto"
):
    """Stream mono 16 kHz signed little-endian PCM16 and return final text after EOF."""
    service.check_enabled(user["id"])
    key = upload_key(request, language, "application/octet-stream")
    return transcription_response(
        await service.transcribe_live(user["id"], key, request.stream(), language)
    )


def upload_key(request: Request, language: str, content_type: str) -> uuid.UUID:
    if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != content_type:
        raise DomainError(415, "unsupported_audio", f"Content-Type must be {content_type}")
    if language not in ("auto", "en", "hi"):
        raise DomainError(422, "unsupported_language", "Language must be auto, en, or hi")
    try:
        key = uuid.UUID(request.headers.get("idempotency-key", ""))
    except ValueError as exc:
        raise DomainError(422, "invalid_idempotency_key", "Idempotency-Key must be a UUID") from exc
    request.state.request_id = str(key)
    return key
