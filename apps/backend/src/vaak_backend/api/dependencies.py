"""FastAPI wiring for concrete services and authenticated account ownership.

Only the application owns pools. Dependencies assemble lightweight services and
share the same wallet transaction implementation with maintenance commands.
"""

from typing import Annotated

from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from vaak_backend.domain.errors import DomainError
from vaak_backend.infra.database import Database
from vaak_backend.service.auth import AuthService
from vaak_backend.service.transcription import TranscriptionService
from vaak_backend.service.wallet import WalletService

bearer = HTTPBearer(auto_error=False)


def get_database(request: Request) -> Database:
    """Reuse the engine owned by this application, never a process-global singleton."""
    return request.app.state.database


DatabaseDep = Annotated[Database, Depends(get_database)]


def get_wallet_service(database: DatabaseDep) -> WalletService:
    """Provide the same ledger rules to auth, transcription and account handlers."""
    return WalletService(database)


WalletDep = Annotated[WalletService, Depends(get_wallet_service)]


def get_auth_service(request: Request, database: DatabaseDep, wallet: WalletDep) -> AuthService:
    """Bind authentication to this app's pools and wallet implementation."""
    return AuthService(database, wallet, getattr(request.app.state, "http", None))


AuthDep = Annotated[AuthService, Depends(get_auth_service)]


def get_transcription_service(
    request: Request, database: DatabaseDep, wallet: WalletDep
) -> TranscriptionService:
    """Bind paid dispatch to the shared client without opening a database transaction."""
    return TranscriptionService(database, wallet, getattr(request.app.state, "http", None))


TranscriptionDep = Annotated[TranscriptionService, Depends(get_transcription_service)]


async def current_account(
    request: Request,
    auth: AuthDep,
    _credential: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
):
    """Resolve opaque bearer ownership before an upload handler reads any bytes."""
    authorization = request.headers.get("authorization", "")
    if not authorization.startswith("Bearer ") or len(authorization) > 300:
        raise DomainError(401, "authentication_required", "Sign in to use this account")
    return await auth.authenticate(authorization[7:])


AccountDep = Annotated[dict, Depends(current_account)]
