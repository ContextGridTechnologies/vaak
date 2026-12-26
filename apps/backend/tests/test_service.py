"""Exercise money and authentication boundaries against a disposable PostgreSQL DB."""

import asyncio
import base64
import hashlib
import io
import json
import os
import unittest
import uuid
import wave
from datetime import timedelta
from decimal import Decimal
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx
from sqlalchemy import insert, select, update
from tests.support import disposable_database, isolate_settings

from vaak_backend.api.application import create_app
from vaak_backend.domain.clock import now
from vaak_backend.domain.errors import DomainError
from vaak_backend.domain.models import attempts, metadata, requests, sessions, users, wallets
from vaak_backend.infra.config import Settings
from vaak_backend.infra.database import Database
from vaak_backend.service.auth import AuthService
from vaak_backend.service.maintenance import MaintenanceService
from vaak_backend.service.transcription import TranscriptionService
from vaak_backend.service.wallet import WalletService


def wav(seconds=1):
    """Produce deterministic PCM audio without external fixture files."""
    output = io.BytesIO()
    with wave.open(output, "wb") as audio:
        audio.setnchannels(1)
        audio.setframerate(16000)
        audio.setsampwidth(2)
        audio.writeframes(b"\0\0" * int(16000 * seconds))
    return output.getvalue()


def challenge(verifier):
    """Derive the native S256 challenge used by desktop login."""
    return (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    )


@unittest.skipUnless(
    os.getenv("TEST_DATABASE_URL"), "Set TEST_DATABASE_URL to a disposable PostgreSQL database"
)
class ServiceTests(unittest.IsolatedAsyncioTestCase):
    """Run account and financial regression checks on real PostgreSQL transactions."""

    async def asyncSetUp(self):
        """Reset a guarded disposable database and provide mocked vendor HTTP."""
        isolate_settings(self)
        disposable_database()
        asyncio.get_running_loop().slow_callback_duration = 5
        self.user = uuid.uuid4()
        self.settings = Settings(
            database_url=os.environ["TEST_DATABASE_URL"],
            managed_enabled=True,
            pilot_user_ids=str(self.user),
            daily_provider_budget_usd="1",
            supabase_url="https://vaak-test.supabase.co",
            supabase_publishable_key="sb_publishable_test",
            groq_api_key="key",
            assemblyai_api_key="assembly-live-test",
        )
        self.database = Database(self.settings)
        self.wallet = WalletService(self.database)
        self.auth = AuthService(self.database, self.wallet)
        self.transcriptions = TranscriptionService(self.database, self.wallet)
        self.maintenance = MaintenanceService(self.database, self.transcriptions)
        async with self.database.engine.begin() as conn:
            await conn.run_sync(metadata.drop_all)
            await conn.run_sync(metadata.create_all)
            await conn.execute(
                insert(users).values(
                    id=self.user, google_sub="stable-sub", email="test@example.com"
                )
            )
        await self.wallet.grant(self.user, 100000, "test-start", "test credit")
        self.token = await self.auth.issue_session(self.user)
        self.app = create_app(self.settings, self.database)
        self.calls = 0
        self.auth_calls = []
        self.supabase_user_id = str(uuid.uuid4())
        self.google_claims = {
            "sub": "stable-sub",
            "email": "test@example.com",
            "email_verified": True,
            "name": "Pilot",
        }

        async def vendor(request):
            """Replace external HTTP only; persistence and service logic remain real."""
            if request.url.host == "vaak-test.supabase.co":
                self.auth_calls.append(request)
                if request.url.path == "/auth/v1/token":
                    return httpx.Response(200, json={"access_token": "supabase-private-token"})
                if request.url.path == "/auth/v1/user":
                    return httpx.Response(
                        200,
                        json={
                            "id": self.supabase_user_id,
                            "user_metadata": {"sub": "forged-metadata"},
                            "identities": [
                                {
                                    "id": self.google_claims["sub"],
                                    "user_id": self.supabase_user_id,
                                    "provider": "google",
                                    "identity_data": self.google_claims,
                                }
                            ],
                        },
                    )
                raise AssertionError("Unexpected Supabase request")
            self.calls += 1
            return httpx.Response(200, json={"text": "Hello world"})

        self.http = httpx.AsyncClient(transport=httpx.MockTransport(vendor))
        self.app.state.http = self.http
        self.client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=self.app), base_url="http://test"
        )
        self.headers = {
            "Authorization": "Bearer " + self.token["accessToken"],
            "Content-Type": "audio/wav",
        }

    async def asyncTearDown(self):
        """Release HTTP clients and pooled database connections after each test."""
        await self.client.aclose()
        await self.http.aclose()
        await self.database.engine.dispose()

    async def post_audio(self, key=None, data=None):
        """Send a raw WAV request with the current test account's bearer token."""
        return await self.client.post(
            "/v1/transcriptions",
            content=data if data is not None else wav(),
            headers={**self.headers, "Idempotency-Key": str(key or uuid.uuid4())},
        )

    async def test_cancelled_wav_releases_credit_and_never_redispatches(self):
        key = uuid.uuid4()
        started = asyncio.Event()

        async def wait_for_cancel(*_args, **_kwargs):
            started.set()
            await asyncio.Event().wait()

        service = TranscriptionService(self.database, self.wallet, self.http)
        with patch.object(self.http, "post", side_effect=wait_for_cancel) as post:
            task = asyncio.create_task(service.transcribe(self.user, key, wav(), "auto"))
            await asyncio.wait_for(started.wait(), timeout=5)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            post.assert_awaited_once()
        wallet = await self.wallet.wallet(self.user)
        self.assertEqual((wallet["balanceMs"], wallet["reservedMs"]), (100000, 0))
        replay = await self.post_audio(key)
        self.assertEqual(replay.json()["error"]["code"], "client_disconnected")
        self.assertEqual(self.calls, 0)
        self.assertEqual((await self.post_audio()).status_code, 200)
        self.assertEqual(self.calls, 1)
        self.assertEqual(await self.wallet.reconcile(), [])

    async def test_credit_race_and_ledger_idempotency(self):
        # A locked wallet must never allow two 60-second holds against 100 seconds.
        """Reject overspending even when two reservations race for the same credit."""
        await self.wallet.grant(self.user, 100000, "test-start", "test credit")

        async def reserve():
            """Return a real admission result or its expected domain rejection."""
            try:
                return await self.transcriptions.reserve(self.user, uuid.uuid4(), "f", 60000)
            except Exception as exc:
                return exc

        results = await asyncio.gather(reserve(), reserve())
        self.assertEqual(sum(isinstance(result, dict) for result in results), 1)
        self.assertEqual(
            next(result for result in results if isinstance(result, DomainError)).code,
            "insufficient_credits",
        )
        request = next(result for result in results if isinstance(result, dict))
        await self.transcriptions.finish(request["id"], None, "provider_failed")
        await self.transcriptions.finish(request["id"], None, "provider_failed")
        wallet = await self.wallet.wallet(self.user)
        self.assertEqual((wallet["balanceMs"], wallet["reservedMs"]), (100000, 0))
        self.assertEqual(await self.wallet.reconcile(), [])

    async def test_live_relays_audio_before_eof_and_charges_measured_duration(self):
        """The provider receives audio before capture finishes and settlement debits once."""
        forwarded = asyncio.Event()
        pcm = bytes(32000)
        key = uuid.uuid4()

        async def capture():
            yield pcm
            await asyncio.wait_for(forwarded.wait(), 2)
            yield pcm

        testcase = self

        class StreamingTransport(httpx.AsyncBaseTransport):
            async def handle_async_request(self, request):
                testcase.assertEqual(request.url.path, "/v1/transcribe/live")
                testcase.assertEqual(request.headers["x-aai-model"], "universal-3-6-pro")
                async for chunk in request.stream:
                    if chunk == pcm:
                        forwarded.set()
                return httpx.Response(200, json={"text": "Hello world"})

        async with httpx.AsyncClient(transport=StreamingTransport()) as http:
            self.app.state.http = http
            headers = {
                **self.headers,
                "Content-Type": "application/octet-stream",
                "Idempotency-Key": str(key),
            }
            response = await self.client.post(
                "/v1/transcriptions/live", headers=headers, content=capture()
            )
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()["chargedMs"], 2000)
            last_audio, wait = response.json()["providerEvents"]
            self.assertEqual(last_audio["eventType"], "backend_last_audio")
            self.assertEqual(wait["eventType"], "provider_response_wait")
            self.assertLessEqual(last_audio["completedAt"], wait["startedAt"])
            self.assertEqual(wait["completedAt"], response.json()["providerResponseReceivedAt"])
            self.assertGreaterEqual(wait["durationMs"], 0)
            repeated = await self.client.post(
                "/v1/transcriptions/live", headers=headers, content=pcm
            )
            self.assertEqual(repeated.json(), response.json())
        wallet = await self.wallet.wallet(self.user)
        self.assertEqual((wallet["balanceMs"], wallet["reservedMs"]), (98000, 0))

    async def test_live_timeout_releases_stalled_upload_before_provider_completion(self):
        """A stalled microphone cannot occupy an admission slot until the vendor timeout."""
        key = uuid.uuid4()

        async def capture():
            yield bytes(32000)
            await asyncio.sleep(0.25)
            yield bytes(32000)

        with patch("vaak_backend.service.transcription.LIVE_UPLOAD_IDLE_SECONDS", 0.02):
            response = await self.client.post(
                "/v1/transcriptions/live",
                headers={
                    **self.headers,
                    "Content-Type": "application/octet-stream",
                    "Idempotency-Key": str(key),
                },
                content=capture(),
            )
        self.assertEqual(response.status_code, 408, response.text)
        self.assertEqual(response.json()["error"]["code"], "upload_stalled")
        self.assertEqual(self.calls, 0)
        wallet = await self.wallet.wallet(self.user)
        self.assertEqual((wallet["balanceMs"], wallet["reservedMs"]), (100000, 0))

    async def test_live_concurrency_across_twenty_accounts(self):
        """Concurrent admissions share a global capacity limit and independent wallets."""
        self.settings.managed_concurrency_limit = 20
        ids = [uuid.uuid4() for _ in range(21)]
        async with self.database.engine.begin() as conn:
            await conn.execute(
                insert(users),
                [
                    {"id": uid, "google_sub": str(uid), "email": "live@example.invalid"}
                    for uid in ids
                ],
            )
        for uid in ids:
            await self.wallet.grant(uid, 5000, str(uid), "pilot concurrency test")

        arrived = 0
        release = asyncio.Event()

        class OverlappingTransport(httpx.AsyncBaseTransport):
            async def handle_async_request(self, request):
                nonlocal arrived
                await request.aread()
                arrived += 1
                await asyncio.wait_for(release.wait(), 10)
                return httpx.Response(200, json={"text": "Hello world"})

        async def audio():
            yield bytes(32_000)

        async with httpx.AsyncClient(transport=OverlappingTransport()) as http:
            service = TranscriptionService(self.database, self.wallet, http)
            tasks = [
                asyncio.create_task(service.transcribe_live(uid, uuid.uuid4(), audio(), "auto"))
                for uid in ids
            ]
            try:
                await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED, timeout=8)
            finally:
                release.set()
                results = await asyncio.gather(*tasks, return_exceptions=True)
        self.assertEqual(arrived, 20)
        self.assertEqual(sum(isinstance(result, dict) for result in results), 20)
        rejected = next(result for result in results if isinstance(result, DomainError))
        self.assertEqual(rejected.code, "concurrency_limit")
        self.assertEqual(await self.wallet.reconcile(), [])

    async def test_transcription_idempotency_and_owner_boundary(self):
        # Retrying a completed key reuses the result and never dispatches a billable POST.
        """Reuse a result once and never disclose it to another account."""
        key = uuid.uuid4()
        first = await self.post_audio(key)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(first.json()["chargedMs"], 1000)
        repeat = await self.post_audio(key)
        self.assertEqual(repeat.json(), first.json())
        self.assertEqual(self.calls, 1)
        different = await self.post_audio(key, wav(2))
        self.assertEqual(different.status_code, 409)
        async with self.database.engine.begin() as conn:
            other = uuid.uuid4()
            await conn.execute(
                insert(users).values(id=other, google_sub="other", email="other@example.com")
            )
        other_tokens = await self.auth.issue_session(other)
        response = await self.client.get(
            f"/v1/transcriptions/{key}",
            headers={"Authorization": "Bearer " + other_tokens["accessToken"]},
        )
        self.assertEqual(response.status_code, 404)
        self.assertEqual(await self.wallet.reconcile(), [])

    async def test_malformed_audio_and_auth_before_upload(self):
        """Reject invalid or oversized audio before dispatch, and require authentication."""
        self.assertEqual((await self.post_audio(data=b"bad")).status_code, 422)
        self.assertEqual((await self.post_audio(data=wav(301))).status_code, 422)
        self.assertEqual(
            (await self.post_audio(data=b"x" * (10 * 1024 * 1024 + 1))).status_code, 413
        )
        response = await self.client.post("/v1/transcriptions", content=b"bad")
        self.assertEqual(response.status_code, 401)
        self.assertEqual(self.calls, 0)

    async def test_provider_failures_release_without_retry(self):
        # Network ambiguity is deliberately not retried: unknown provider cost is ours.
        """Release customer credit once across uncertain or malformed vendor outcomes."""
        for behavior in ("timeout", "http", "empty", "malformed"):

            async def vendor(_request, behavior=behavior):
                """Replace external HTTP only; persistence and service logic remain real."""
                self.calls += 1
                if behavior == "timeout":
                    raise httpx.ReadTimeout("uncertain")
                if behavior == "http":
                    return httpx.Response(500)
                return httpx.Response(
                    200, json={"text": ""} if behavior == "empty" else {"wrong": True}
                )

            self.http._transport = httpx.MockTransport(vendor)
            key = uuid.uuid4()
            response = await self.post_audio(key)
            self.assertEqual(response.status_code, 502, response.text)
            self.assertEqual(response.json()["error"]["requestId"], str(key))
            await self.post_audio(key)
        self.assertEqual(self.calls, 4)
        self.assertEqual((await self.wallet.wallet(self.user))["balanceMs"], 100000)
        self.assertEqual((await self.wallet.wallet(self.user))["reservedMs"], 0)

    async def test_expired_reservation_cannot_late_debit(self):
        """Prevent a late vendor response from charging an already released hold."""
        record = await self.transcriptions.reserve(self.user, uuid.uuid4(), "fingerprint", 60000)
        async with self.database.engine.begin() as conn:
            await conn.execute(
                update(requests)
                .where(requests.c.id == record["id"])
                .values(deadline_at=now() - timedelta(seconds=31))
            )
        await self.maintenance.expire()
        await self.transcriptions.finish(record["id"], {"text": "late"}, None)
        self.assertEqual((await self.wallet.wallet(self.user))["balanceMs"], 100000)
        self.assertEqual(await self.wallet.reconcile(), [])

    async def test_session_failures_identify_the_stage_without_logging_credentials(self):
        """Distinguish a refused refresh from a refused upload without request contents."""
        refresh = self.token["refreshToken"]
        rotated = await self.client.post("/v1/auth/refresh", json={"refreshToken": refresh})
        self.assertEqual(rotated.status_code, 200)
        with self.assertLogs("uvicorn.error", level="WARNING") as logs:
            upload = await self.client.post(
                "/v1/transcriptions/live?language=private-query",
                headers=self.headers,
                content=b"private-audio",
            )
            replay = await self.client.post("/v1/auth/refresh", json={"refreshToken": refresh})
        self.assertEqual((upload.status_code, replay.status_code), (401, 401))
        self.assertEqual(self.calls, 0)
        for response, stage, message in zip(
            (upload, replay), ("access", "refresh"), logs.output, strict=True
        ):
            self.assertEqual(response.json()["error"]["code"], "invalid_session")
            self.assertIn(f"managed_auth_failure stage={stage}", message)
            if stage == "refresh":
                self.assertIn("reason=reused", message)
            self.assertIn(response.headers["X-Request-ID"], message)
            for private in (refresh, self.token["accessToken"], "private-query", "private-audio"):
                self.assertNotIn(private, message)

    async def test_refresh_replay_revokes_entire_family(self):
        """Invalidate newly rotated credentials when an old refresh token is replayed."""
        body = {"refreshToken": self.token["refreshToken"]}
        rotated = await self.client.post("/v1/auth/refresh", json=body)
        self.assertEqual(rotated.status_code, 200)
        self.assertEqual((await self.client.post("/v1/auth/refresh", json=body)).status_code, 401)
        response = await self.client.get(
            "/v1/me", headers={"Authorization": "Bearer " + rotated.json()["accessToken"]}
        )
        self.assertEqual(response.status_code, 401)

    async def test_supabase_handoff_state_pkce_verifier_and_replay(self):
        """Bind both PKCE legs and consume each callback and handoff only once."""
        verifier = "v" * 43
        body = {
            "desktopChallenge": challenge(verifier),
            "loopbackUri": "http://127.0.0.1:49152/callback",
        }
        for uri in (
            "http://localhost:49152/callback",
            "http://127.0.0.1:80/callback",
            "http://127.0.0.1:49152/other",
        ):
            invalid = await self.client.post(
                "/v1/auth/google/start", json={**body, "loopbackUri": uri}
            )
            self.assertEqual(invalid.status_code, 422)
        start = (await self.client.post("/v1/auth/google/start", json=body)).json()
        self.assertEqual(
            (await self.client.get("/v1/auth/google/callback?code=x&state=wrong")).status_code, 400
        )
        self.assertEqual(self.auth_calls, [])
        async with self.database.engine.connect() as conn:
            attempt = (
                (
                    await conn.execute(
                        select(attempts).where(attempts.c.id == uuid.UUID(start["flowId"]))
                    )
                )
                .mappings()
                .one()
            )
        auth_url = urlsplit(start["authorizationUrl"])
        query = parse_qs(auth_url.query)
        self.assertEqual(auth_url.netloc, "vaak-test.supabase.co")
        self.assertEqual(auth_url.path, "/auth/v1/authorize")
        self.assertEqual(query["provider"], ["google"])
        self.assertEqual(query["code_challenge_method"], ["s256"])
        self.assertEqual(query["code_challenge"], [challenge(attempt["provider_verifier"])])
        self.assertNotEqual(query["code_challenge"], [body["desktopChallenge"]])
        self.assertEqual(
            query["redirect_to"],
            [self.settings.public_base_url + "/v1/auth/google/callback?state=" + start["state"]],
        )
        self.assertNotIn(attempt["provider_verifier"], str(start))
        callback_params = {"code": "supabase-code", "state": start["state"]}
        callback = await self.client.get("/v1/auth/google/callback", params=callback_params)
        self.assertEqual(callback.status_code, 302, callback.text)
        self.assertEqual(len(self.auth_calls), 2)
        token_request, user_request = self.auth_calls
        self.assertEqual(token_request.url.params["grant_type"], "pkce")
        self.assertEqual(
            json.loads(token_request.content),
            {"auth_code": "supabase-code", "code_verifier": attempt["provider_verifier"]},
        )
        self.assertEqual(token_request.headers["apikey"], "sb_publishable_test")
        self.assertEqual(user_request.headers["authorization"], "Bearer supabase-private-token")
        self.assertEqual(
            (await self.client.get("/v1/auth/google/callback", params=callback_params)).status_code,
            400,
        )
        self.assertEqual(len(self.auth_calls), 2)
        location = callback.headers["location"]
        self.assertTrue(location.startswith(body["loopbackUri"] + "?"))
        self.assertNotIn("supabase-private-token", location)
        async with self.database.engine.connect() as conn:
            self.assertIsNone(
                await conn.scalar(
                    select(attempts.c.provider_verifier).where(attempts.c.id == attempt["id"])
                )
            )
        handoff = parse_qs(urlsplit(location).query)["handoffCode"][0]
        exchange = {"flowId": start["flowId"], "handoffCode": handoff, "verifier": "wrong" * 10}
        self.assertEqual(
            (await self.client.post("/v1/auth/google/exchange", json=exchange)).status_code, 401
        )
        exchange["verifier"] = verifier
        tokens = await self.client.post("/v1/auth/google/exchange", json=exchange)
        self.assertEqual(tokens.status_code, 200)
        profile = await self.client.get(
            "/v1/me", headers={"Authorization": "Bearer " + tokens.json()["accessToken"]}
        )
        # The Google subject reuses the existing wallet; editable metadata cannot link accounts.
        self.assertEqual(profile.json()["id"], str(self.user))
        self.assertEqual(profile.json()["displayName"], "Pilot")
        self.assertEqual((await self.wallet.wallet(self.user))["balanceMs"], 100000)
        self.assertEqual(
            (await self.client.post("/v1/auth/google/exchange", json=exchange)).status_code, 401
        )

    async def test_actual_duration_and_duplicate_inflight(self):
        # The customer pays whole seconds, while usage and provider cost use real audio.
        """Keep measured duration separate from charge and deduplicate in-flight calls."""
        key = uuid.uuid4()
        arrived, release = asyncio.Event(), asyncio.Event()

        async def vendor(_request):
            """Replace external HTTP only; persistence and service logic remain real."""
            self.calls += 1
            arrived.set()
            await release.wait()
            return httpx.Response(200, json={"text": "short"})

        self.http._transport = httpx.MockTransport(vendor)
        first = asyncio.create_task(self.post_audio(key, wav(0.1)))
        await arrived.wait()
        duplicate = await self.post_audio(key, wav(0.1))
        self.assertEqual(duplicate.status_code, 202)
        self.assertEqual(duplicate.json()["requestId"], str(key))
        release.set()
        result = (await first).json()
        self.assertEqual((result["durationMs"], result["chargedMs"]), (100, 1000))
        self.assertEqual(self.calls, 1)
        async with self.database.engine.connect() as conn:
            row = (await conn.execute(select(requests))).mappings().one()
        self.assertEqual((row["duration_ms"], row["planned_charge_ms"]), (100, 1000))
        self.assertIsNone(row["actual_cost_usd"])
        await self.transcriptions.finish(row["id"], {"text": "duplicate"}, None)
        self.assertEqual((await self.wallet.wallet(self.user))["balanceMs"], 99000)

    async def test_reconcile_blocks_inconsistent_account(self):
        # Detection freezes spending but preserves the discrepancy for operator review.
        """Freeze inconsistent credit without rewriting ledger evidence."""
        async with self.database.engine.begin() as conn:
            await conn.execute(
                update(wallets).where(wallets.c.user_id == self.user).values(balance_ms=99999)
            )
        self.assertEqual(await self.wallet.reconcile(), [str(self.user)])
        response = await self.post_audio()
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["error"]["code"], "billing_hold")

    async def test_google_identity_rejections_and_start_admission(self):
        """Reject unverified Google profiles and bound unauthenticated login writes."""
        body = {
            "desktopChallenge": challenge("v" * 43),
            "loopbackUri": "http://127.0.0.1:49152/callback",
        }
        valid = self.google_claims.copy()
        for claim, value in (
            ("email_verified", False),
            ("sub", ""),
            ("email", "invalid"),
            ("name", "n" * 201),
            ("sub", None),
        ):
            self.google_claims = {**valid, claim: value}
            start = (await self.client.post("/v1/auth/google/start", json=body)).json()
            response = await self.client.get(
                "/v1/auth/google/callback", params={"code": "x", "state": start["state"]}
            )
            self.assertEqual(response.status_code, 401, claim)
            self.assertNotIn("supabase-private-token", response.text)
        for _ in range(5):
            self.assertEqual(
                (await self.client.post("/v1/auth/google/start", json=body)).status_code, 200
            )
        response = await self.client.post(
            "/v1/auth/google/start", json=body, headers={"X-Forwarded-For": "1.2.3.4"}
        )
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers["Retry-After"], "60")

    async def test_supabase_failures_cannot_issue_or_replay_sessions(self):
        """Cancellation, expired state and upstream failure never create a handoff."""
        body = {
            "desktopChallenge": challenge("v" * 43),
            "loopbackUri": "http://127.0.0.1:49152/callback",
        }
        for failure in (
            "cancel",
            "expired",
            "provider",
            "redirect",
            "timeout",
            "non_google",
            "malformed",
        ):
            start = (await self.client.post("/v1/auth/google/start", json=body)).json()
            if failure == "expired":
                async with self.database.engine.begin() as conn:
                    await conn.execute(
                        update(attempts)
                        .where(attempts.c.id == uuid.UUID(start["flowId"]))
                        .values(expires_at=now() - timedelta(seconds=1))
                    )
            if failure not in ("cancel", "expired"):

                async def unavailable(request, failure=failure):
                    """Exercise transport failures without following token-bearing redirects."""
                    if failure == "timeout":
                        raise httpx.ReadTimeout("private-provider-token", request=request)
                    if failure == "redirect":
                        return httpx.Response(302, headers={"Location": "https://evil.example"})
                    if failure == "non_google":
                        if request.url.path.endswith("/token"):
                            return httpx.Response(
                                200, json={"access_token": "private-provider-token"}
                            )
                        return httpx.Response(200, json={"identities": [{"provider": "email"}]})
                    if failure == "malformed":
                        return httpx.Response(200, json={"access_token": []})
                    return httpx.Response(500, json={"error": "private-provider-token"})

                self.http._transport = httpx.MockTransport(unavailable)
            response = await self.client.get(
                "/v1/auth/google/callback",
                params={
                    "code": "code",
                    "state": start["state"],
                    "error": "access_denied" if failure == "cancel" else "",
                },
            )
            self.assertEqual(response.status_code, 400 if failure == "expired" else 401)
            self.assertNotIn("private-provider-token", response.text)
            async with self.database.engine.connect() as conn:
                attempt = (
                    (
                        await conn.execute(
                            select(attempts).where(attempts.c.id == uuid.UUID(start["flowId"]))
                        )
                    )
                    .mappings()
                    .one()
                )
            self.assertIsNone(attempt["handoff_hash"])
            if failure != "expired":
                self.assertIsNone(attempt["provider_verifier"])
                self.assertEqual(
                    (
                        await self.client.get(
                            "/v1/auth/google/callback",
                            params={"code": "retry", "state": start["state"]},
                        )
                    ).status_code,
                    400,
                )

    async def test_login_available_without_enabling_paid_transcription(self):
        """Google sign-in must work before speech keys, credits or spending are enabled."""
        self.settings.managed_enabled = False
        self.settings.groq_api_key = ""
        self.settings.daily_provider_budget_usd = None
        capabilities = (await self.client.get("/v1/capabilities")).json()
        self.assertTrue(capabilities["loginEnabled"])
        self.assertFalse(capabilities["managedEnabled"])
        start = (
            await self.client.post(
                "/v1/auth/google/start",
                json={
                    "desktopChallenge": challenge("v" * 43),
                    "loopbackUri": "http://127.0.0.1:49152/callback",
                },
            )
        ).json()
        response = await self.client.get(
            "/v1/auth/google/callback", params={"code": "code", "state": start["state"]}
        )
        self.assertEqual(response.status_code, 302)
        self.assertEqual((await self.post_audio()).status_code, 503)

    async def test_capabilities_wallet_and_bounded_usage(self):
        """Expose the fixed price while keeping history reads bounded."""
        self.assertEqual((await self.client.get("/health/live")).status_code, 200)
        capabilities = (await self.client.get("/v1/capabilities")).json()
        self.assertFalse(capabilities["paymentsEnabled"])
        self.assertEqual(capabilities["price"]["creditMs"], 30000000)
        self.assertEqual(
            (await self.client.get("/v1/wallet", headers=self.headers)).json()["balanceMs"], 100000
        )
        self.assertEqual(
            (await self.client.get("/v1/usage?limit=101", headers=self.headers)).status_code, 422
        )

    async def test_wallet_reports_eligibility_for_live_dictation(self):
        async def eligible():
            response = await self.client.get("/v1/wallet", headers=self.headers)
            self.assertEqual(response.status_code, 200)
            return response.json()["liveEligible"]

        self.assertTrue(await eligible())
        for field, disabled in (
            ("managed_enabled", False),
            ("pilot_user_ids", ""),
            ("assemblyai_api_key", ""),
        ):
            with self.subTest(field=field), patch.object(self.settings, field, disabled):
                self.assertFalse(await eligible())
        async with self.database.engine.begin() as conn:
            await conn.execute(
                update(users).where(users.c.id == self.user).values(billing_hold=True)
            )
        self.assertFalse(await eligible())
        async with self.database.engine.begin() as conn:
            await conn.execute(
                update(users).where(users.c.id == self.user).values(billing_hold=False)
            )
            await self.wallet.lock_account(conn, self.user)
            await self.wallet.apply_entry(conn, self.user, "spent", -99001, 0, "test usage")
        self.assertFalse(await eligible())
        await self.wallet.grant(self.user, 1, "threshold", "one second available")
        self.assertTrue(await eligible())
        self.assertEqual(self.calls, 0)

    async def test_budget_rate_and_global_admission(self):
        """Keep all pilot admission checks inside the serialized reservation boundary."""
        # A cost floor applies even for very short audio and must not reserve
        # customer credit when the provider budget cannot cover one dispatch.
        self.settings.daily_provider_budget_usd = Decimal("0.0001")
        with self.assertRaises(DomainError) as blocked:
            await self.transcriptions.reserve(self.user, uuid.uuid4(), "short", 100)
        self.assertEqual(blocked.exception.code, "provider_budget")
        self.assertEqual((await self.wallet.wallet(self.user))["reservedMs"], 0)
        self.settings.daily_provider_budget_usd = Decimal("1")
        for _ in range(10):
            record = await self.transcriptions.reserve(self.user, uuid.uuid4(), "short", 100)
            await self.transcriptions.finish(record["id"], None, "provider_failed")
        with self.assertRaises(DomainError) as blocked:
            await self.transcriptions.reserve(self.user, uuid.uuid4(), "short", 100)
        self.assertEqual(blocked.exception.code, "rate_limit")
        others = [uuid.uuid4() for _ in range(3)]
        async with self.database.engine.begin() as conn:
            for user_id in others:
                await conn.execute(
                    insert(users).values(
                        id=user_id, google_sub=str(user_id), email="pilot@example.com"
                    )
                )
        for user_id in others:
            await self.wallet.grant(user_id, 1000, str(user_id), "admission test")
        admitted = []
        for user_id in others[:2]:
            admitted.append(await self.transcriptions.reserve(user_id, uuid.uuid4(), "short", 100))
        with self.assertRaises(DomainError) as blocked:
            await self.transcriptions.reserve(others[2], uuid.uuid4(), "short", 100)
        self.assertEqual(blocked.exception.code, "concurrency_limit")
        for record in admitted:
            await self.transcriptions.finish(record["id"], None, "provider_failed")
        self.assertEqual(await self.wallet.reconcile(), [])

    async def test_grant_conflict_cache_and_expired_session(self):
        """Keep grants immutable and expired credentials/results terminal."""
        with self.assertRaises(DomainError) as conflict:
            await self.wallet.grant(self.user, 100001, "test-start", "test credit")
        self.assertEqual(conflict.exception.code, "reference_conflict")
        for amount in (0, -1, 30000001):
            with self.assertRaises(ValueError):
                await self.wallet.grant(self.user, amount, "bad", "invalid")
        key = uuid.uuid4()
        self.assertEqual((await self.post_audio(key)).status_code, 200)
        async with self.database.engine.begin() as conn:
            await conn.execute(
                update(requests)
                .where(requests.c.idempotency_key == key)
                .values(cache_expires_at=now() - timedelta(seconds=1))
            )
        await self.maintenance.expire()
        expired = await self.post_audio(key)
        self.assertEqual(expired.status_code, 409)
        self.assertEqual(self.calls, 1)
        async with self.database.engine.begin() as conn:
            await conn.execute(
                update(sessions).values(family_expires_at=now() - timedelta(seconds=1))
            )
        self.assertEqual((await self.client.get("/v1/me", headers=self.headers)).status_code, 401)
        await self.maintenance.expire()
        async with self.database.engine.connect() as conn:
            self.assertEqual(len((await conn.execute(select(sessions))).all()), 0)
