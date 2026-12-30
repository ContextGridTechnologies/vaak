"""Protect native API contracts and resource wiring without external credentials."""

import unittest
import uuid
from unittest.mock import patch

import httpx
from tests.support import isolate_settings

from vaak_backend.api.application import create_app
from vaak_backend.api.dependencies import current_account
from vaak_backend.domain.policy import PRICE
from vaak_backend.infra.config import Settings
from vaak_backend.infra.database import Database
from vaak_backend.service.wallet import WalletService


class APIContractTests(unittest.IsolatedAsyncioTestCase):
    """Check public schemas, safe validation and application resource cleanup."""

    def setUp(self):
        isolate_settings(self)

    async def test_openapi_describes_native_auth_and_raw_audio(self):
        """Keep documentation usable for clients without exposing internal model fields."""
        database = Database(Settings(_env_file=None))
        try:
            spec = create_app(database=database).openapi()
            paths = spec["paths"]
            auth = paths["/v1/auth/google/exchange"]["post"]
            self.assertEqual(
                auth["responses"]["200"]["content"]["application/json"]["schema"]["$ref"],
                "#/components/schemas/Tokens",
            )
            self.assertNotIn("security", auth)
            audio = paths["/v1/transcriptions"]["post"]
            self.assertEqual(audio["security"], [{"HTTPBearer": []}])
            self.assertIn("audio/wav", audio["requestBody"]["content"])
            header = next(
                parameter
                for parameter in audio["parameters"]
                if parameter["name"] == "Idempotency-Key"
            )
            self.assertTrue(header["required"])
            self.assertEqual(header["schema"]["format"], "uuid")
            self.assertEqual(
                audio["responses"]["202"]["content"]["application/json"]["schema"]["$ref"],
                "#/components/schemas/Processing",
            )
            self.assertEqual(
                audio["responses"]["422"]["content"]["application/json"]["schema"]["$ref"],
                "#/components/schemas/ErrorResponse",
            )
            properties = spec["components"]["schemas"]["StartBody"]["properties"]
            self.assertEqual(set(properties), {"desktopChallenge", "loopbackUri"})
        finally:
            await database.engine.dispose()

    async def test_invalid_credentials_are_redacted_and_pools_close(self):
        """Validation must never echo a submitted token, including through error details."""
        database = Database(Settings(_env_file=None))
        app = create_app(database=database)
        original_dispose = database.engine.dispose

        async def dispose_engine(_engine):
            """Observe cleanup at the class boundary because AsyncEngine instances are slotted."""
            await original_dispose()

        with patch.object(
            type(database.engine), "dispose", autospec=True, side_effect=dispose_engine
        ) as dispose:
            async with app.router.lifespan_context(app):
                http = app.state.http
                self.assertFalse(http.follow_redirects)
                self.assertFalse(http.is_closed)
                async with httpx.AsyncClient(
                    transport=httpx.ASGITransport(app=app), base_url="http://test"
                ) as client:
                    secret = "private-token"
                    response = await client.post("/v1/auth/refresh", json={"refreshToken": secret})
                    self.assertEqual(response.status_code, 422)
                    self.assertNotIn(secret, response.text)
                    self.assertEqual(response.json()["error"]["code"], "invalid_request")
                    self.assertEqual(
                        response.json()["error"]["requestId"], response.headers["X-Request-ID"]
                    )
                    self.assertEqual(response.headers["Cache-Control"], "no-store")
                    self.assertEqual(response.headers["Referrer-Policy"], "no-referrer")
            self.assertTrue(http.is_closed)
            dispose.assert_awaited_once_with(database.engine)

    async def test_saved_audio_eligibility_is_separate_from_balance_and_live(self):
        """The selected WAV duration determines the minimum credit, not the live threshold."""
        user = {"id": uuid.uuid4(), "status": "active", "billing_hold": False}
        settings = Settings(
            managed_enabled=True,
            pilot_user_ids=str(user["id"]),
            groq_api_key="test",
            daily_provider_budget_usd="1",
        )
        database = Database(settings)
        self.addAsyncCleanup(database.engine.dispose)
        app = create_app(database=database)
        app.dependency_overrides[current_account] = lambda: user
        balance = {"balanceMs": 1000, "reservedMs": 1000, "availableMs": 0, "price": PRICE}
        with patch.object(WalletService, "wallet", side_effect=lambda _: balance.copy()):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://test"
            ) as client:

                async def eligibility():
                    response = await client.get("/v1/wallet")
                    self.assertEqual(response.status_code, 200)
                    data = response.json()
                    return data["batchEligible"], data["liveEligible"]

                self.assertEqual(await eligibility(), (True, False))
                balance.update(reservedMs=0, availableMs=1000)
                self.assertEqual(await eligibility(), (True, False))
                settings.assemblyai_api_key = "test"
                self.assertEqual(await eligibility(), (True, True))
                with patch.object(settings, "groq_api_key", ""):
                    self.assertEqual(await eligibility(), (False, True))
                with patch.object(settings, "pilot_user_ids", ""):
                    self.assertEqual(await eligibility(), (False, False))
                user["billing_hold"] = True
                self.assertEqual(await eligibility(), (False, False))

    async def test_profile_filters_internal_account_fields(self):
        """The transport schema must preserve camelCase and exclude stored secret hashes."""
        database = Database(Settings(_env_file=None))
        app = create_app(database=database)
        user_id = uuid.uuid4()

        async def account():
            """Replace ownership resolution only; exercise the real profile route and schema."""
            return {
                "id": user_id,
                "email": "test@example.com",
                "display_name": "Pilot",
                "status": "active",
                "family_id": uuid.uuid4(),
                "refresh_hash": "private-hash",
            }

        app.dependency_overrides[current_account] = account
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://test"
            ) as client:
                response = await client.get("/v1/me")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(
                response.json(),
                {
                    "id": str(user_id),
                    "email": "test@example.com",
                    "displayName": "Pilot",
                    "status": "active",
                },
            )
        finally:
            await database.engine.dispose()
