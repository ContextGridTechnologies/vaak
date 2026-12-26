"""Compose FastAPI routes, safe errors and application-scoped resource lifetimes.

Provider clients and the PostgreSQL engine are closed on shutdown. No access
logging is enabled here because OAuth query strings contain short-lived secrets.
"""

import asyncio
import logging
import uuid
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from vaak_backend.domain.errors import DomainError, InvalidSessionError
from vaak_backend.infra.config import Settings
from vaak_backend.infra.database import Database
from vaak_backend.service.billing import Billing
from vaak_backend.service.billing_worker import run_billing

from .routers import account, auth, billing, system, transcription


async def domain_error(request: Request, exc: DomainError):
    """Render stable public errors without reflecting submitted or provider bodies."""
    if isinstance(exc, InvalidSessionError):
        logging.getLogger("uvicorn.error").warning(
            "managed_auth_failure stage=%s reason=%s request=%s endpoint=%s",
            exc.stage,
            exc.reason,
            request.state.request_id,
            request.scope["route"].name,
        )
    headers = {"Retry-After": str(exc.retry_after)} if exc.retry_after else None
    return JSONResponse(
        status_code=exc.status,
        content={
            "error": {
                "code": exc.code,
                "message": exc.message,
                "requestId": request.state.request_id,
                "retryable": exc.retryable,
            }
        },
        headers=headers,
    )


async def validation_error(request: Request, _exc: RequestValidationError):
    """Hide validation input because it can contain tokens or OAuth codes."""
    return await domain_error(
        request, DomainError(422, "invalid_request", "Request parameters are invalid")
    )


async def http_error(request: Request, exc: HTTPException):
    """Keep framework HTTP errors inside the same public error contract."""
    return await domain_error(
        request,
        DomainError(exc.status_code, "invalid_request", "Requested operation is unavailable"),
    )


def create_app(settings: Settings | None = None, database: Database | None = None) -> FastAPI:
    """Build the API with injectable settings and a real database for integration checks."""
    database = database or Database(settings or Settings())

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        """Share one HTTP pool and close both HTTP and database resources at shutdown."""
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(90, connect=10), follow_redirects=False
        ) as http:
            app.state.http = http
            worker = None
            if database.settings.dodo_api_key:
                worker = asyncio.create_task(run_billing(Billing(database, http)))
            try:
                yield
            finally:
                if worker:
                    worker.cancel()
                    await asyncio.gather(worker, return_exceptions=True)
                await database.engine.dispose()

    app = FastAPI(title="Vaak managed dictation", version="0.1.0", lifespan=lifespan)
    app.state.database = database

    @app.middleware("http")
    async def request_context(request: Request, call_next):
        """Attach safe correlation and response headers without retaining submitted secrets."""
        # Generate IDs locally. Never log bearer headers, OAuth queries, audio or text.
        request.state.request_id = str(uuid.uuid4())
        response = await call_next(request)
        response.headers["X-Request-ID"] = request.state.request_id
        response.headers["Cache-Control"] = "no-store"
        response.headers["Referrer-Policy"] = "no-referrer"
        return response

    app.add_exception_handler(DomainError, domain_error)
    app.add_exception_handler(RequestValidationError, validation_error)
    app.add_exception_handler(HTTPException, http_error)
    for router in (
        system.router,
        auth.router,
        account.router,
        transcription.router,
    ):
        app.include_router(router)
    if database.settings.dodo_api_key:
        app.include_router(billing.router)
    return app
