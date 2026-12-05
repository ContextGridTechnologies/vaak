"""Typed transcription and paginated usage responses for the desktop client."""

from typing import Literal
from uuid import UUID

from .common import APIModel


class Processing(APIModel):
    """Signal safe same-key polling while a dispatch is in progress."""

    request_id: UUID
    status: Literal["processing"]


class TranscriptionResult(APIModel):
    """Return normalized text with the settled charge and remaining balance."""

    request_id: UUID
    provider_id: Literal["vaak"]
    model: str
    text: str
    duration_ms: int
    charged_ms: int
    balance_ms: int
    provider_request_started_at: str
    provider_response_received_at: str
    provider_events: list[dict]


class UsageItem(APIModel):
    """Expose usage metadata without retaining transcript content."""

    request_id: UUID
    status: Literal["processing", "succeeded", "failed", "expired"]
    duration_ms: int
    charged_ms: int
    created_at: str


class UsagePage(APIModel):
    """Carry one bounded owner-scoped page and its continuation cursor."""

    items: list[UsageItem]
    next_cursor: UUID | None
