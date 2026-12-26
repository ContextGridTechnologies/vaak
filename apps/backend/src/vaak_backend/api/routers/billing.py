"""Authenticated checkout and signed server-to-server notifications."""

from typing import Annotated
from uuid import UUID

import sqlalchemy as sa
from fastapi import APIRouter, Header, Request, Response
from fastapi.responses import HTMLResponse
from pydantic import Field

from vaak_backend.domain.errors import DomainError
from vaak_backend.domain.models import orders
from vaak_backend.service.billing import Billing

from ..dependencies import AccountDep, DatabaseDep
from ..schemas.common import APIModel

router = APIRouter(prefix="/v1/billing", tags=["Billing"])


class Checkout(APIModel):
    pack_id: str = Field(max_length=60)
    country: str = Field(pattern="^[A-Z]{2}$")


@router.get("/offer")
async def offer(request: Request, database: DatabaseDep, user: AccountDep):
    return await Billing(database, request.app.state.http).offer(user)


@router.post("/checkouts")
async def checkout(
    request: Request,
    database: DatabaseDep,
    user: AccountDep,
    body: Checkout,
    idempotency_key: Annotated[UUID, Header()],
    response: Response,
):
    response.headers["Cache-Control"] = "no-store"
    return await Billing(database, request.app.state.http).checkout(
        user["id"], idempotency_key, body.pack_id, body.country
    )


@router.post("/orders/{order_id}/resume")
async def resume(order_id: UUID, request: Request, database: DatabaseDep, user: AccountDep):
    async with database.engine.connect() as conn:
        order = (
            (await conn.execute(sa.select(orders).filter_by(id=order_id, user_id=user["id"])))
            .mappings()
            .first()
        )
    if order is None:
        raise DomainError(404, "order_missing", "Order not found")
    return await Billing(database, request.app.state.http).checkout(
        user["id"], order["request_key"], order["pack"], order["country"]
    )


@router.get("/orders/{order_id}")
async def status(order_id: UUID, database: DatabaseDep, user: AccountDep):
    async with database.engine.connect() as conn:
        state = await conn.scalar(
            sa.select(orders.c.status).where(
                orders.c.id == order_id, orders.c.user_id == user["id"]
            )
        )
    if state is None:
        raise DomainError(404, "order_missing", "Order not found")
    return {"orderId": order_id, "status": state}


@router.post("/webhooks/dodo", status_code=204)
async def receive(request: Request, database: DatabaseDep):
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > 262144:
            raise DomainError(413, "invalid_webhook", "Webhook too large")
        raw.extend(chunk)
    await Billing(database, request.app.state.http).receive(request.headers, bytes(raw))
    return Response(status_code=204)


@router.get("/return", response_class=HTMLResponse)
async def checkout_return():
    """A fixed navigation link only. Never trust or echo the checkout query string."""
    return HTMLResponse(
        """<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Check your order in Vaak</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f5f3ee;color:#162025;font:16px/1.55 system-ui,sans-serif;
     min-height:100svh;display:grid;place-items:center;padding:20px}
main{max-width:480px;padding:clamp(24px,6vw,44px);background:#fffdf9;border:1px solid #deded6;border-radius:20px}
header{display:flex;align-items:center;gap:10px;font-size:21px;font-weight:700}
svg{stroke:#b94328;stroke-width:3;stroke-linecap:round}
small{margin-left:auto;font-size:13px;color:#92311d;background:#f9e8de;padding:4px 10px;border-radius:20px}
h1{margin:32px 0 12px;font-size:clamp(27px,5vw,34px);line-height:1.15;letter-spacing:-.04em}
p{margin:0;color:#4d585f}
a{display:block;text-align:center;background:#af4027;color:white;text-decoration:none;
  font-weight:600;border-radius:9px;margin:26px 0 16px;padding:12px}
a:hover{background:#92311d}a:focus-visible{outline:3px solid #162025;outline-offset:3px}
footer{font-size:14px;color:#555f66}
</style></head><body><main>
<header><svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
<path d="M4 12v4M9 7v14M14 3v22M19 8v12M24 12v4"/></svg>Vaak<small>Test mode</small></header>
<h1>Check your order in Vaak</h1>
<p>Open your account to see the payment status and credit balance.
If you already paid, wait for confirmation before trying again.</p>
<a href="vaak://account/credits">Open Vaak</a>
<footer>If the app stays closed, open Vaak on your desktop and select Account.</footer>
</main></body></html>""",
        headers={
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
        },
    )
