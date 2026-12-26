"""Dodo sandbox adapter through real API, wallet and disposable PostgreSQL."""

import asyncio
import base64
import json
import os
import unittest
import uuid
from datetime import timedelta

import httpx
import sqlalchemy as sa
from sqlalchemy.engine import make_url
from standardwebhooks.webhooks import Webhook

from vaak_backend.api.application import create_app
from vaak_backend.domain.clock import now
from vaak_backend.domain.errors import DomainError
from vaak_backend.domain.models import entries, events, metadata, orders, users
from vaak_backend.domain.policy import PRICE
from vaak_backend.infra.config import Settings
from vaak_backend.infra.database import Database
from vaak_backend.service.auth import AuthService
from vaak_backend.service.billing import Billing
from vaak_backend.service.billing_worker import process_one
from vaak_backend.service.transcription import TranscriptionService
from vaak_backend.service.wallet import WalletService

SECRET = "whsec_" + base64.b64encode(b"fixture-only-sandbox-secret").decode()


class Configuration(unittest.TestCase):
    def test_local_only(self):
        user = str(uuid.uuid4())
        values = {
            "_env_file": None,
            "database_url": "postgresql+asyncpg://localhost/vaak_sandbox",
            "managed_enabled": True,
            "assemblyai_api_key": "fixture",
            "daily_provider_budget_usd": 1,
            "pilot_user_ids": user,
            "billing_pilot_user_ids": user,
            "billing_allowed_countries": "US,GB",
            "dodo_business_id": "biz",
            "dodo_product_id": "pdt",
            "dodo_api_key": "test",
            "dodo_webhook_secret": SECRET,
            "payments_enabled": True,
        }
        self.assertTrue(Settings(**values).payments_enabled)
        for patch in [
            {"app_env": "production"},
            {"dodo_mode": "live"},
            {"billing_allowed_countries": "IN"},
            {"database_url": "postgresql+asyncpg://remote/vaak_sandbox"},
            {"dodo_webhook_secret": ""},
            {"dodo_webhook_secret": "whsec_!"},
            {"pilot_user_ids": ""},
        ]:
            with self.assertRaises(ValueError):
                Settings(**(values | patch))


@unittest.skipUnless(os.getenv("TEST_DATABASE_URL"), "Requires local disposable PostgreSQL")
class Sandbox(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        url = make_url(os.environ["TEST_DATABASE_URL"])
        if url.host not in ("127.0.0.1", "localhost") or not url.database.endswith("_test"):
            raise RuntimeError("Disposable local *_test database required")
        self.uid = uuid.uuid4()
        self.other = uuid.uuid4()
        # Inject the test fixture after guarding the dedicated unit-test database.
        settings = Settings(
            _env_file=None, database_url=os.environ["TEST_DATABASE_URL"]
        ).model_copy(
            update={
                "managed_enabled": True,
                "payments_enabled": True,
                "assemblyai_api_key": "fixture",
                "daily_provider_budget_usd": 1,
                "billing_pilot_user_ids": str(self.uid),
                "pilot_user_ids": str(self.uid),
                "billing_allowed_countries": "US,GB",
                "dodo_business_id": "biz",
                "dodo_product_id": "pdt",
                "dodo_product_id_1100": "medium",
                "dodo_product_id_2500": "large",
            }
        )
        settings.dodo_api_key = type(settings.dodo_api_key)("test")
        settings.dodo_webhook_secret = type(settings.dodo_webhook_secret)(SECRET)
        self.db = Database(settings)
        self.addAsyncCleanup(self.db.engine.dispose)
        async with self.db.engine.begin() as conn:
            await conn.run_sync(metadata.drop_all)
            await conn.run_sync(metadata.create_all)
            for uid in (self.uid, self.other):
                await conn.execute(
                    users.insert().values(id=uid, google_sub=str(uid), email="qa@example.invalid")
                )
        self.wallet = WalletService(self.db)
        auth = AuthService(self.db, self.wallet)
        self.token = (await auth.issue_session(self.uid))["accessToken"]
        self.other_token = (await auth.issue_session(self.other))["accessToken"]
        self.headers = {"Authorization": "Bearer " + self.token}
        self.key = str(uuid.uuid4())
        self.payment = {
            "payment_id": "pay_1",
            "business_id": "biz",
            "billing": {"country": "US"},
            "checkout_session_id": "cks_1",
            "currency": "USD",
            "total_amount": 500,
            "tax": 0,
            "product_cart": [{"product_id": "pdt", "quantity": 1}],
            "status": "succeeded",
            "disputes": [],
            "refunds": [],
        }
        self.url = "https://test.checkout.dodopayments.com/session/cks_1"
        self.session = {"id": "cks_1", "payment_id": "pay_1", "payment_status": "succeeded"}
        self.calls = []
        app = create_app(database=self.db)
        app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(self.vendor))
        self.addAsyncCleanup(app.state.http.aclose)
        self.service = Billing(self.db, app.state.http)
        self.client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        )
        self.addAsyncCleanup(self.client.aclose)

    async def asyncTearDown(self):
        async with self.db.engine.begin() as conn:
            await conn.run_sync(metadata.drop_all)

    async def vendor(self, req):
        self.assertEqual(req.url.host, "test.dodopayments.com")
        self.assertEqual(req.headers["Authorization"], "Bearer test")
        if req.url.path == "/checkouts":
            body = json.loads(req.content)
            self.assertEqual(body["billing_currency"], "USD")
            self.assertFalse(body["feature_flags"]["allow_currency_selection"])
            self.assertFalse(body["feature_flags"]["require_terms_acceptance"])
            self.assertEqual(body["product_cart"], self.payment["product_cart"])
            self.payment["metadata"] = body["metadata"]
            self.calls.append(req.headers["idempotency-key"])
            return httpx.Response(200, json={"checkout_url": self.url, "session_id": "cks_1"})
        if req.url.path == "/checkouts/cks_1":
            return httpx.Response(200, json=self.session)
        self.assertEqual(req.url.path, "/payments/pay_1")
        return httpx.Response(200, json=self.payment)

    async def start(self, country="US", key=None, pack=PRICE["id"]):
        return await self.client.post(
            "/v1/billing/checkouts",
            headers={**self.headers, "Idempotency-Key": key or self.key},
            json={"packId": pack, "country": country},
        )

    async def notify(self, event_id="evt_1", kind="payment.succeeded", tamper=False, age=0):
        raw = json.dumps(
            {
                "type": kind,
                "business_id": "biz",
                "data": {
                    "payment_id": "pay_1",
                    "refund_id": event_id.removeprefix("evt_"),
                    "dispute_id": "dp_1",
                },
            }
        ).encode()
        at = now() - timedelta(seconds=age)
        headers = {
            "webhook-id": event_id,
            "webhook-timestamp": str(int(at.timestamp())),
            "webhook-signature": Webhook(SECRET).sign(event_id, at, raw),
        }
        return await self.client.post(
            "/v1/billing/webhooks/dodo", headers=headers, content=raw + b" " if tamper else raw
        )

    async def balance(self):
        return (await self.wallet.wallet(self.uid))["balanceMs"]

    async def test_medium_bonus_and_refund(self):
        offer = (await self.client.get("/v1/billing/offer", headers=self.headers)).json()
        self.assertEqual(
            [(p["amountMinor"], p["creditMs"]) for p in offer["packs"]],
            [(500, 30000000), (1000, 66000000), (2000, 150000000)],
        )
        self.payment["product_cart"][0]["product_id"] = "medium"
        self.payment["total_amount"] = 1000
        self.assertEqual((await self.start(pack="usd_10_1100")).status_code, 200)
        self.assertEqual((await self.start(pack="usd_20_2500")).status_code, 409)
        await process_one(self.service, orders)
        self.assertEqual(await self.balance(), 66000000)
        self.payment["refunds"] = [
            {
                "refund_id": "1",
                "amount": 500,
                "payment_id": "pay_1",
                "currency": "USD",
                "status": "succeeded",
            }
        ]
        await self.service.settle(self.payment)
        self.assertEqual(await self.balance(), 33000000)

    async def test_large_pack(self):
        self.assertEqual((await self.start(pack="other")).status_code, 400)
        self.payment["product_cart"][0]["product_id"] = "large"
        self.payment["total_amount"] = 2000
        self.assertEqual((await self.start(pack="usd_20_2500")).status_code, 200)
        await process_one(self.service, orders)
        await self.service.settle(self.payment)
        self.assertEqual(await self.balance(), 150000000)

    async def test_large_underpayment(self):
        self.payment["product_cart"][0]["product_id"] = "large"
        self.assertEqual((await self.start(pack="usd_20_2500")).status_code, 200)
        await process_one(self.service, orders)
        self.assertEqual(await self.balance(), 0)

    async def test_country_owner_and_idempotency(self):
        self.assertEqual((await self.start("IN")).status_code, 400)
        self.assertFalse(self.calls)
        r = await self.start()
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json(), (await self.start()).json())
        self.assertEqual(len(set(self.calls)), 1)
        self.assertEqual((await self.start("GB")).status_code, 409)
        self.assertEqual((await self.start(key=str(uuid.uuid4()))).status_code, 409)
        path = "/v1/billing/orders/" + r.json()["orderId"]
        resumed = await self.client.post(path + "/resume", headers=self.headers)
        self.assertEqual(resumed.json(), r.json())
        other = await self.client.post(
            path + "/resume", headers={"Authorization": "Bearer " + self.other_token}
        )
        self.assertEqual(other.status_code, 404)
        self.assertEqual(
            (
                await self.client.get(path, headers={"Authorization": "Bearer " + self.other_token})
            ).status_code,
            404,
        )
        self.assertEqual(
            (await self.client.get(path, headers=self.headers)).json()["status"], "pending"
        )
        self.assertEqual(await self.balance(), 0)

    async def test_signed_replay_and_worker(self):
        await self.start()
        self.assertEqual((await self.notify(tamper=True)).status_code, 400)
        self.assertEqual((await self.notify(age=600)).status_code, 400)
        results = await asyncio.gather(*(self.notify() for _ in range(20)))
        self.assertTrue(all(r.status_code == 204 for r in results))
        self.assertEqual(await self.balance(), 0)
        await self.notify("evt_2")
        await asyncio.gather(*(process_one(self.service, events) for _ in range(3)))
        self.assertEqual(await self.balance(), 30_000_000)
        async with self.db.engine.connect() as conn:
            self.assertEqual(await conn.scalar(sa.select(sa.func.count()).select_from(entries)), 1)
            self.assertEqual(await conn.scalar(sa.select(sa.func.count()).select_from(events)), 2)

    async def test_missing_event_reconciliation_and_refunds(self):
        await self.start()
        await process_one(self.service, orders)
        self.assertEqual(await self.balance(), 30_000_000)
        for i in (1, 2):
            self.payment["refunds"].append(
                {
                    "refund_id": str(i),
                    "amount": 250,
                    "payment_id": "pay_1",
                    "currency": "USD",
                    "status": "succeeded",
                }
            )
            await self.notify("evt_" + str(i), "refund.succeeded")
            await process_one(self.service, events)
            await self.service.settle(self.payment)
            self.assertEqual(await self.balance(), 30_000_000 - 15_000_000 * i)
        self.payment["refunds"] = []
        await self.service.settle(self.payment)
        self.assertEqual(await self.balance(), 0)

    async def test_mismatch_is_quarantined(self):
        await self.start()
        self.payment["billing"]["country"] = "IN"
        await self.notify()
        await process_one(self.service, events)
        self.assertEqual(await self.balance(), 0)
        self.assertFalse(
            (await self.client.get("/v1/billing/offer", headers=self.headers)).json()["eligible"]
        )

    async def test_decline_and_return_never_grant(self):
        await self.start()
        self.payment["status"] = "failed"
        await self.notify(kind="payment.failed")
        await process_one(self.service, events)
        response = await self.client.get(
            "/v1/billing/return?status=succeeded&email=private@example.invalid&next=https://evil.example"
        )
        self.assertEqual(response.status_code, 200)
        self.assertIn('href="vaak://account/credits"', response.text)
        self.assertNotIn("succeeded", response.text)
        self.assertNotIn("private@example.invalid", response.text)
        self.assertNotIn("evil.example", response.text)
        self.assertEqual(response.headers["referrer-policy"], "no-referrer")
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertIn("frame-ancestors 'none'", response.headers["content-security-policy"])
        self.assertEqual(await self.balance(), 0)

    async def test_untrusted_url_rejected(self):
        self.url = "https://evil.example/session/cks_1"
        self.assertEqual((await self.start()).status_code, 502)
        self.assertEqual(await self.balance(), 0)

    async def test_tax_then_dispute(self):
        await self.start()
        self.payment.update(total_amount=540, tax=40)
        await process_one(self.service, orders)
        self.assertEqual(await self.balance(), 30_000_000)
        self.payment["disputes"] = [{"dispute_id": "dp_1", "dispute_status": "dispute_opened"}]
        await self.notify(kind="dispute.opened")
        await process_one(self.service, events)
        async with self.db.engine.connect() as conn:
            self.assertTrue(
                await conn.scalar(sa.select(users.c.billing_hold).filter_by(id=self.uid))
            )
            self.assertEqual(await conn.scalar(sa.select(orders.c.status)), "review")

    async def test_disabled_checkout_still_fulfils_paid_order(self):
        await self.start()
        self.db.settings.payments_enabled = False
        self.assertGreaterEqual((await self.start()).status_code, 400)
        self.assertEqual((await self.notify()).status_code, 204)
        await process_one(self.service, events)
        self.assertEqual(await self.balance(), 30_000_000)

    async def test_unconfirmed_refund_is_retried(self):
        await self.start()
        self.payment["refunds"] = [
            {
                "payment_id": "pay_1",
                "refund_id": "old",
                "amount": 100,
                "currency": "USD",
                "status": "succeeded",
            }
        ]
        await self.notify(kind="refund.succeeded")
        await process_one(self.service, events)
        async with self.db.engine.connect() as conn:
            self.assertIsNone(await conn.scalar(sa.select(events.c.processed_at)))
            self.assertEqual(await conn.scalar(sa.select(events.c.attempts)), 1)
        self.assertEqual(await self.balance(), 0)

    async def test_currency_mismatch(self):
        await self.start()
        self.payment["currency"] = "EUR"
        await process_one(self.service, orders)
        self.assertEqual(await self.balance(), 0)

    async def test_purchase_spend_replay_failure_and_refund(self):
        await self.start()
        await self.notify()
        await asyncio.gather(process_one(self.service, events), process_one(self.service, orders))
        self.assertEqual(await self.balance(), 30_000_000)
        speech = TranscriptionService(self.db, self.wallet)
        key = uuid.uuid4()
        request = await speech.reserve(self.uid, key, "sample", 30_000)
        self.assertEqual((await self.wallet.wallet(self.uid))["reservedMs"], 30_000)
        for _ in range(2):
            await speech.finish(request["id"], {"text": "test"}, None)
        replay = await speech.reserve(self.uid, key, "sample", 30_000)
        self.assertFalse(replay["new"])
        self.assertEqual(await self.balance(), 29_970_000)
        second = await speech.reserve(self.uid, uuid.uuid4(), "failed", 5000)
        await speech.finish(second["id"], None, "provider_failed")
        wallet = (await self.client.get("/v1/wallet", headers=self.headers)).json()
        self.assertEqual((wallet["availableMs"], wallet["reservedMs"]), (29_970_000, 0))
        self.payment["refunds"] = [
            {
                "refund_id": "1",
                "amount": 500,
                "payment_id": "pay_1",
                "currency": "USD",
                "status": "succeeded",
            }
        ]
        await asyncio.gather(*(self.service.settle(self.payment) for _ in range(3)))
        self.assertEqual((await self.wallet.wallet(self.uid))["availableMs"], 0)
        self.assertEqual(await self.balance(), -30_000)
        async with self.db.engine.connect() as conn:
            self.assertTrue(
                await conn.scalar(sa.select(users.c.billing_hold).filter_by(id=self.uid))
            )
            self.assertEqual(await conn.scalar(sa.select(orders.c.status)), "review")
        with self.assertRaises(DomainError):
            await speech.reserve(self.uid, uuid.uuid4(), "blocked", 1000)
        self.assertEqual(await self.wallet.reconcile(), [])

    async def test_checkout_lost_response_and_recovery(self):
        self.url = "https://test.checkout.dodopayments.com/session/wrong"
        self.assertEqual((await self.start()).status_code, 502)
        offer = (await self.client.get("/v1/billing/offer", headers=self.headers)).json()
        self.assertTrue(offer["pendingOrderId"])
        self.url = "https://test.checkout.dodopayments.com/session/cks_1"
        resumed = await self.client.post(
            "/v1/billing/orders/" + offer["pendingOrderId"] + "/resume", headers=self.headers
        )
        self.assertEqual(resumed.status_code, 200)
        self.assertEqual(self.calls, [offer["pendingOrderId"]] * 2)
        await process_one(self.service, orders)
        self.assertEqual(await self.balance(), 30_000_000)

    async def test_expired_unpaid_session_unlocks_next_purchase(self):
        await self.start()
        self.session.update(
            payment_id=None,
            payment_status=None,
            expires_at=(now() - timedelta(minutes=1)).isoformat(),
        )
        await process_one(self.service, orders)
        offer = (await self.client.get("/v1/billing/offer", headers=self.headers)).json()
        self.assertIsNone(offer["pendingOrderId"])
        self.assertEqual(await self.balance(), 0)

    async def test_processing_payment_is_not_abandoned_on_link_expiry(self):
        await self.start()
        self.session.update(
            payment_status="processing", expires_at=(now() - timedelta(minutes=1)).isoformat()
        )
        self.payment["status"] = "processing"
        await process_one(self.service, orders)
        self.assertEqual((await self.start(key=str(uuid.uuid4()))).status_code, 409)
        self.assertEqual(await self.balance(), 0)

    async def test_unexpected_cart_addon_never_grants(self):
        await self.start()
        self.payment["product_cart"][0]["addons"] = [{"addon_id": "extra", "quantity": 1}]
        await process_one(self.service, orders)
        self.assertEqual(await self.balance(), 0)

    async def test_parallel_checkout_requests_create_one_pending_order(self):
        results = await asyncio.gather(*(self.start(key=str(uuid.uuid4())) for _ in range(6)))
        self.assertEqual(sorted(r.status_code for r in results), [200] + [409] * 5)
        self.assertEqual(len(self.calls), 1)

    async def test_unsigned_or_oversize_deliveries_rejected(self):
        for body, expected in [(b"{}", 400), (b"x" * 262145, 413)]:
            r = await self.client.post("/v1/billing/webhooks/dodo", content=body)
            self.assertEqual(r.status_code, expected)
        self.assertFalse(await process_one(self.service, events))

    async def test_refund_protects_inflight_reservation(self):
        await self.start()
        await process_one(self.service, orders)
        speech = TranscriptionService(self.db, self.wallet)
        request = await speech.reserve(self.uid, uuid.uuid4(), "in-flight", 10_000)
        self.payment["refunds"] = [
            {
                "refund_id": "1",
                "amount": 500,
                "payment_id": "pay_1",
                "currency": "USD",
                "status": "succeeded",
            }
        ]
        await self.service.settle(self.payment)
        wallet = await self.wallet.wallet(self.uid)
        self.assertEqual((wallet["reservedMs"], wallet["availableMs"]), (10_000, 0))
        await speech.finish(request["id"], None, "cancelled")
        self.assertEqual((await self.wallet.wallet(self.uid))["reservedMs"], 0)
        self.assertEqual(await self.wallet.reconcile(), [])

    async def test_future_expiry_preserves_unpaid_order(self):
        r = await self.start()
        self.session.update(
            payment_id=None,
            payment_status=None,
            expires_at=(now() + timedelta(hours=1)).isoformat(),
        )
        async with self.db.engine.begin() as conn:
            await conn.execute(orders.update().values(created_at=now() - timedelta(hours=25)))
        await process_one(self.service, orders)
        self.assertEqual(
            (await self.client.get("/v1/billing/offer", headers=self.headers)).json()[
                "pendingOrderId"
            ],
            r.json()["orderId"],
        )

    async def test_refund_arrives_before_payment_event(self):
        await self.start()
        self.payment["refunds"] = [
            {
                "refund_id": "1",
                "amount": 500,
                "payment_id": "pay_1",
                "currency": "USD",
                "status": "succeeded",
            }
        ]
        await self.notify("evt_1", "refund.succeeded")
        await process_one(self.service, events)
        await self.notify("evt_2")
        await process_one(self.service, events)
        async with self.db.engine.connect() as conn:
            self.assertFalse(
                await conn.scalar(sa.select(users.c.billing_hold).filter_by(id=self.uid))
            )
            self.assertEqual(await conn.scalar(sa.select(orders.c.status)), "refunded")
            self.assertEqual(await conn.scalar(sa.select(sa.func.count()).select_from(entries)), 2)
        self.assertEqual(await self.balance(), 0)
