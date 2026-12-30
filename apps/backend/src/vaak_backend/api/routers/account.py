"""Authenticated profile, wallet and bounded usage reads."""

from fastapi import APIRouter

from ..dependencies import AccountDep, DatabaseDep, TranscriptionDep, WalletDep
from ..schemas.auth import AccountProfile
from ..schemas.common import ERROR_RESPONSES
from ..schemas.transcription import UsagePage
from ..schemas.wallet import WalletBalance

router = APIRouter(prefix="/v1", tags=["Account"], responses=ERROR_RESPONSES)


@router.get("/me", response_model=AccountProfile)
async def me(user: AccountDep):
    """Expose the signed-in profile without session-family or provider details."""
    return {
        "id": str(user["id"]),
        "email": user["email"],
        "displayName": user["display_name"],
        "status": user["status"],
    }


@router.get("/wallet", response_model=WalletBalance)
async def wallet(user: AccountDep, service: WalletDep, database: DatabaseDep):
    """Read available credit after excluding in-flight reservations."""
    balance = await service.wallet(user["id"])
    eligible = (
        database.settings.managed_for(user["id"])
        and user["status"] == "active"
        and not user["billing_hold"]
    )
    # Saved audio has a known duration. Check its full cost against availableMs separately.
    balance["batchEligible"] = eligible and bool(database.settings.groq_api_key)
    balance["liveEligible"] = (
        eligible and bool(database.settings.assemblyai_api_key) and balance["availableMs"] >= 1000
    )
    return balance


@router.get("/usage", response_model=UsagePage)
async def usage(
    user: AccountDep, service: TranscriptionDep, limit: int = 20, cursor: str | None = None
):
    """Page only the authenticated owner's transcription metadata."""
    return await service.usage(user["id"], limit, cursor)
