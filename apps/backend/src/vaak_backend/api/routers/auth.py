"""Thin HTTP handlers for Google handoff and rotating account credentials."""

from fastapi import APIRouter, Request
from fastapi.responses import RedirectResponse

from ..dependencies import AccountDep, AuthDep
from ..schemas.auth import ExchangeBody, LoginStart, RefreshBody, SignedOut, StartBody, Tokens
from ..schemas.common import ERROR_RESPONSES

router = APIRouter(prefix="/v1/auth", tags=["Authentication"], responses=ERROR_RESPONSES)


@router.post("/google/start", response_model=LoginStart)
async def google_start(body: StartBody, request: Request, service: AuthDep):
    """Bind browser authorization to one validated native PKCE challenge."""
    return await service.google_start(
        body.desktop_challenge,
        body.loopback_uri,
        request.client.host if request.client else "unknown",
    )


@router.get("/google/callback", response_class=RedirectResponse, status_code=302)
async def google_callback(service: AuthDep, state: str = "", code: str = "", error: str = ""):
    """Return only the one-use handoff to the previously bound loopback URL."""
    return RedirectResponse(await service.google_callback(state, code, error), status_code=302)


@router.post("/google/exchange", response_model=Tokens)
async def google_exchange(body: ExchangeBody, service: AuthDep):
    """Consume the handoff and verifier exactly once."""
    return await service.google_exchange(body.flow_id, body.handoff_code, body.verifier)


@router.post("/refresh", response_model=Tokens)
async def refresh(body: RefreshBody, service: AuthDep):
    """Rotate the opaque refresh credential and detect replay."""
    return await service.refresh(body.refresh_token)


@router.post("/logout", response_model=SignedOut)
async def logout(user: AccountDep, service: AuthDep):
    """Revoke every credential descended from the current login."""
    await service.logout(user)
    return {"status": "signed_out"}
