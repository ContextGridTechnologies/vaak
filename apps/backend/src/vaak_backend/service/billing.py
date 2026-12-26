"""Test-mode checkout and atomic, replay-safe account settlement."""

import logging
import uuid
from datetime import timedelta

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert
from standardwebhooks.webhooks import Webhook, WebhookVerificationError

from vaak_backend.domain.clock import now
from vaak_backend.domain.errors import DomainError
from vaak_backend.domain.models import events, orders, users
from vaak_backend.domain.policy import PRICE
from vaak_backend.infra.dodo import ID, Dodo, verified_totals
from vaak_backend.service.wallet import WalletService

log = logging.getLogger("uvicorn.error")


class Billing:
    def __init__(self, database, http):
        self.engine = database.engine
        self.settings = database.settings
        self.wallet = WalletService(database)
        self.provider = Dodo(database.settings, http)
        self.scope = {"business": self.settings.dodo_business_id, "mode": self.settings.dodo_mode}

    def catalog(self):
        s = self.settings
        return {
            pack: (
                product,
                {"packId": pack, "currency": "USD", "amountMinor": amount, "creditMs": units},
            )
            for pack, product, amount, units in (
                (PRICE["id"], s.dodo_product_id, PRICE["amountMinor"], PRICE["creditMs"]),
                ("usd_10_1100", s.dodo_product_id_1100, 1000, 66_000_000),
                ("usd_20_2500", s.dodo_product_id_2500, 2000, 150_000_000),
            )
            if product
        }

    def eligible(self, user):
        s = self.settings
        return (
            s.payments_enabled
            and s.managed_enabled
            and user["status"] == "active"
            and not user["billing_hold"]
            and user["id"] in s.pilot_ids()
            and user["id"] in s.billing_ids()
        )

    async def offer(self, user):
        enabled = self.eligible(user)
        async with self.engine.connect() as conn:
            pending = await conn.scalar(
                sa.select(orders.c.id).filter_by(**self.scope, user_id=user["id"], status="pending")
            )
        return {
            "eligible": enabled,
            "packs": [price for _, price in self.catalog().values()] if enabled else [],
            "countries": sorted(self.settings.billing_countries()) if enabled else [],
            "packId": PRICE["id"],
            "amountMinor": PRICE["amountMinor"],
            "currency": "USD",
            "creditMs": PRICE["creditMs"],
            "pendingOrderId": pending,
        }

    async def checkout(self, uid, key, pack, country):
        catalog = self.catalog()
        if pack not in catalog or country not in self.settings.billing_countries():
            raise DomainError(
                400, "unsupported_offer", "This pack or billing country is unavailable"
            )
        product, price = catalog[pack]
        async with self.engine.begin() as conn:
            user = (
                (await conn.execute(sa.select(users).filter_by(id=uid).with_for_update()))
                .mappings()
                .one()
            )
            if not self.eligible(user):
                raise DomainError(403, "billing_disabled", "Top-ups unavailable for this account")
            existing = sa.select(orders).filter_by(user_id=uid)
            order = (await conn.execute(existing.filter_by(request_key=key))).mappings().first()
            if order:
                if (
                    order["country"] != country
                    or order["pack"] != pack
                    or order["product"] != product
                    or order["price"] != price["amountMinor"]
                    or order["units"] != price["creditMs"]
                    or order["currency"] != price["currency"]
                    or order["business"] != self.scope["business"]
                    or order["mode"] != self.scope["mode"]
                ):
                    raise DomainError(409, "checkout_conflict", "Checkout details have changed")
                if order["status"] != "pending":
                    return {"orderId": order["id"], "status": order["status"], "checkoutUrl": None}
                if order["created_at"] < now() - timedelta(hours=23):
                    raise DomainError(409, "expired_checkout", "Check this order with support")
            else:
                if await conn.scalar(existing.filter_by(status="pending").limit(1)):
                    raise DomainError(409, "checkout_pending", "A checkout is already pending")
                recent = await conn.scalar(
                    sa.select(sa.func.count())
                    .select_from(orders)
                    .where(
                        orders.c.user_id == uid, orders.c.created_at > now() - timedelta(hours=1)
                    )
                )
                if recent >= 5:
                    raise DomainError(429, "checkout_limit", "Too many checkout requests")
                order = (
                    (
                        await conn.execute(
                            insert(orders)
                            .values(
                                **self.scope,
                                id=uuid.uuid4(),
                                user_id=uid,
                                request_key=key,
                                pack=pack,
                                country=country,
                                currency=price["currency"],
                                price=price["amountMinor"],
                                units=price["creditMs"],
                                product=product,
                            )
                            .returning(orders)
                        )
                    )
                    .mappings()
                    .one()
                )
        return await self.open_session(order)

    async def open_session(self, order):
        sid, url = await self.provider.checkout(order)
        async with self.engine.begin() as conn:
            state = await conn.scalar(
                sa.update(orders)
                .filter_by(id=order["id"])
                .where(sa.or_(orders.c.session_id.is_(None), orders.c.session_id == sid))
                .values(session_id=sid, updated_at=now())
                .returning(orders.c.status)
            )
            if not state:
                raise DomainError(409, "checkout_conflict", "Session changed")
        return {
            "orderId": order["id"],
            "status": state,
            "checkoutUrl": url if state == "pending" else None,
        }

    async def receive(self, headers, raw):
        if not self.settings.dodo_webhook_secret:
            raise DomainError(404, "billing_disabled", "Webhook is disabled")
        try:
            payload = Webhook(self.settings.dodo_webhook_secret.get_secret_value()).verify(
                raw, dict(headers)
            )
            eid = headers["webhook-id"]
            if not ID.fullmatch(eid) or payload["business_id"] != self.scope["business"]:
                raise ValueError
            kind = payload["type"]
            if not kind.startswith(("payment.", "refund.", "dispute.")):
                return
            pid = payload["data"]["payment_id"]
            object_id = payload["data"][kind.split(".")[0] + "_id"]
            if not ID.fullmatch(object_id):
                raise ValueError
            if not ID.fullmatch(pid) or len(kind) > 80:
                raise ValueError
        except (
            WebhookVerificationError,
            ValueError,
            OverflowError,
            KeyError,
            TypeError,
            AttributeError,
            OSError,
        ):
            raise DomainError(400, "invalid_webhook", "Invalid webhook") from None
        async with self.engine.begin() as conn:
            await conn.execute(
                insert(events)
                .values(**self.scope, event_id=eid, object_id=object_id, kind=kind, payment_id=pid)
                .on_conflict_do_nothing()
            )

    async def settle(self, data, expected_id=None):
        """Authoritative payment fetched before taking locks. Never credit from browser callbacks."""
        pid = data["payment_id"]
        sid = data.get("checkout_session_id")
        if not sid:
            raise ValueError("Missing checkout session")
        async with self.engine.begin() as conn:
            order = (
                (
                    await conn.execute(
                        sa.select(orders).filter_by(**self.scope, session_id=sid).with_for_update()
                    )
                )
                .mappings()
                .one_or_none()
            )
            if not order or (expected_id and order["id"] != expected_id):
                raise ValueError("Unmatched session")
            state = data.get("status")
            if state != "succeeded":
                if state in ("failed", "cancelled") and order["status"] == "pending":
                    await conn.execute(
                        sa.update(orders)
                        .filter_by(id=order["id"])
                        .values(status="failed", updated_at=now())
                    )
                elif state not in ("failed", "cancelled"):
                    raise ValueError("Provider confirmation pending")
                return
            uid = order["user_id"]
            account = await self.wallet.lock_account(conn, uid)
            try:
                if order["status"] == "review" or order["payment_id"] not in (None, pid):
                    raise ValueError("Additional payment")
                gross, tax, refund = verified_totals(order, data)
            except (ValueError, KeyError, TypeError, AttributeError):
                await conn.execute(
                    sa.update(orders)
                    .filter_by(id=order["id"])
                    .values(status="review", updated_at=now())
                )
                await conn.execute(sa.update(users).filter_by(id=uid).values(billing_hold=True))
                log.error("billing_review order=%s", order["id"])
                return
            if refund < order["refunded"]:
                return
            prefix = f"dodo:{order['id']}"
            granted = await self.wallet.apply_entry(
                conn, uid, prefix, order["units"], 0, "Dodo credit purchase"
            )
            delta = (
                refund * order["units"] // order["price"]
                - order["refunded"] * order["units"] // order["price"]
            )
            status = "refunded" if refund == order["price"] else "credited"
            if delta:
                await self.wallet.apply_entry(
                    conn, uid, f"{prefix}:refund:{refund}", -delta, 0, "Dodo refund"
                )
                available = account["balance_ms"] - account["reserved_ms"]
                if available + (order["units"] if granted else 0) < delta:
                    # Keep the reversal and any active reservation intact for reconciliation.
                    status = "review"
                    await conn.execute(sa.update(users).filter_by(id=uid).values(billing_hold=True))
                    log.warning("billing_refund_review order=%s", order["id"])
            await conn.execute(
                sa.update(orders)
                .filter_by(id=order["id"])
                .values(
                    payment_id=pid,
                    gross=gross,
                    tax=tax,
                    invoice_id=data.get("invoice_id"),
                    refunded=refund,
                    status=status,
                    updated_at=now(),
                )
            )
            log.info("billing_settled order=%s refunded_minor=%d", order["id"], refund)
