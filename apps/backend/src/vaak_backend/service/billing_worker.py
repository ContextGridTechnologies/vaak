"""Recover interrupted deliveries and check pending sandbox orders without client polling."""

import asyncio
import logging
from datetime import datetime, timedelta

import sqlalchemy as sa

from vaak_backend.domain.clock import now
from vaak_backend.domain.errors import DomainError
from vaak_backend.domain.models import events, orders

log = logging.getLogger("uvicorn.error")


async def process_one(service, table):
    """Lease one row. A crash after ledger commit is safe to replay."""
    is_event = table is events
    query = sa.select(table).filter_by(**service.scope).where(table.c.next_check <= sa.func.now())
    if is_event:
        query = query.where(events.c.processed_at.is_(None), events.c.attempts < 12)
    else:
        query = query.filter_by(status="pending")
    async with service.engine.begin() as conn:
        row = (
            (
                await conn.execute(
                    query.order_by(table.c.next_check).limit(1).with_for_update(skip_locked=True)
                )
            )
            .mappings()
            .first()
        )
        if not row:
            return False
        update = sa.update(table).filter_by(
            **{col.name: row[col.name] for col in table.primary_key}
        )
        if is_event:
            lease = update.values(
                attempts=row["attempts"] + 1,
                next_check=sa.func.now() + timedelta(seconds=min(30 * 2 ** row["attempts"], 900)),
            )
        else:
            lease = update.values(next_check=sa.func.now() + timedelta(seconds=60))
        await conn.execute(lease)
    try:
        if is_event:
            data = await service.provider.payment(row["payment_id"])
            if row["kind"] == "payment.succeeded" and data.get("status") != "succeeded":
                raise ValueError("Not yet confirmed")
            if row["kind"].startswith("dispute.") and not any(
                d.get("dispute_id") == row["object_id"] for d in data.get("disputes", [])
            ):
                raise ValueError("Missing dispute")
            if row["kind"] == "refund.succeeded" and not any(
                r.get("refund_id") == row["object_id"] and r.get("status") == "succeeded"
                for r in data.get("refunds", [])
            ):
                raise ValueError("Missing refund")
            await service.settle(data)
            async with service.engine.begin() as conn:
                await conn.execute(update.values(processed_at=now()))
        elif row["session_id"]:
            session = await service.provider.request("/checkouts/" + row["session_id"])
            if session.get("id") != row["session_id"]:
                raise ValueError("Unexpected checkout session")
            if session.get("payment_id"):
                await service.settle(
                    await service.provider.payment(session["payment_id"]), row["id"]
                )
            elif (
                session.get("payment_status") is None
                and session.get("expires_at")
                and datetime.fromisoformat(session["expires_at"]) <= now()
            ):
                async with service.engine.begin() as conn:
                    await conn.execute(
                        update.filter_by(status="pending").values(status="failed", updated_at=now())
                    )
        elif row["created_at"] < now() - timedelta(hours=23):
            async with service.engine.begin() as conn:
                await conn.execute(
                    update.filter_by(status="pending", session_id=None).values(
                        status="review", updated_at=now()
                    )
                )
        elif service.settings.payments_enabled and row["created_at"] < now() - timedelta(
            seconds=30
        ):
            await service.open_session(row)
    except (DomainError, ValueError, TypeError, KeyError):
        log.warning(
            "billing_sync_deferred type=%s reference=%s",
            table.name,
            row.get("event_id", row.get("id")),
        )
        if is_event and row["attempts"] == 11:
            log.error("billing_delivery_exhausted event=%s", row["event_id"])
    return True


async def run_billing(service):
    while True:
        try:
            active = await process_one(service, events)
            pending = await process_one(service, orders)
            await asyncio.sleep(0.2 if active or pending else 3)
        except Exception as exc:
            # Keep retrying after outages. Provider content and SQL parameters stay private.
            log.error("billing_worker_error class=%s", type(exc).__name__)
            await asyncio.sleep(10)
