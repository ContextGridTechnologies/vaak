"""Public health and capability routes used by desktop and deployment probes."""

from fastapi import APIRouter

from vaak_backend.domain.errors import DomainError
from vaak_backend.domain.policy import MAX_DURATION_MS, MODEL, PRICE

from ..dependencies import DatabaseDep
from ..schemas.common import ERROR_RESPONSES
from ..schemas.system import Capabilities, Live, Ready

router = APIRouter(tags=["System"], responses=ERROR_RESPONSES)


@router.get("/health/live", response_model=Live)
async def live():
    """Report process liveness independently of database health."""
    return {"status": "ok"}


@router.get("/health/ready", response_model=Ready)
async def ready(database: DatabaseDep):
    """Admit traffic only when the database has the expected schema revision."""
    try:
        if not await database.is_ready():
            raise ValueError("Unexpected schema")
    except Exception as exc:
        raise DomainError(503, "not_ready", "Database or schema is unavailable", True, 5) from exc
    return {"status": "ready"}


@router.get("/v1/capabilities", response_model=Capabilities)
async def capabilities(database: DatabaseDep):
    """Advertise the fixed optional-service contract without disclosing credentials."""
    return {
        "loginEnabled": bool(
            database.settings.supabase_url and database.settings.supabase_publishable_key
        ),
        "managedEnabled": database.settings.managed_enabled,
        "paymentsEnabled": database.settings.payments_enabled,
        "price": PRICE,
        "maxDurationMs": MAX_DURATION_MS,
        "model": MODEL,
    }
