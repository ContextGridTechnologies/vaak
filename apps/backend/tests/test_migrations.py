"""Verify the actual initial migration and readiness, using a guarded local test DB."""

import asyncio
import os
import unittest
import uuid
from pathlib import Path

import httpx
import sqlalchemy as sa
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from sqlalchemy.engine import make_url

from vaak_backend.api.application import create_app
from vaak_backend.domain.models import entries, metadata, users, wallets
from vaak_backend.infra.bootstrap import bootstrap
from vaak_backend.infra.config import SCHEMA_REVISION, Settings
from vaak_backend.infra.database import Database


@unittest.skipUnless(
    os.getenv("TEST_DATABASE_URL"), "Set TEST_DATABASE_URL to a disposable PostgreSQL database"
)
class MigrationTests(unittest.IsolatedAsyncioTestCase):
    """Verify migrations and deployed API privileges against disposable PostgreSQL."""

    async def test_bootstrap_under_nonsuperuser_role_creator(self):
        """Exercise the complete hosted role-bootstrap flow without superuser privileges."""
        database = make_url(os.environ["TEST_DATABASE_URL"])
        if database.host not in ("localhost", "127.0.0.1", "::1") or not database.database.endswith(
            "_test"
        ):
            raise RuntimeError("Refusing database creation: use a local database ending _test")
        asyncio.get_running_loop().slow_callback_duration = 5
        admin = Database(Settings(database_url=database.render_as_string(hide_password=False)))
        suffix = uuid.uuid4().hex
        operator = "vaak_test_operator_" + suffix
        isolated_database = "vaak_bootstrap_" + suffix + "_test"
        operator_password = "disposable-test-operator-password-12345"
        operator_store = Database(
            Settings(
                database_url=database.set(
                    database=isolated_database, username=operator, password=operator_password
                ).render_as_string(hide_password=False)
            )
        )
        role_created = database_created = False
        environment = ("VAAK_MIGRATION_DB_PASSWORD", "VAAK_API_DB_PASSWORD", "DATABASE_URL")
        previous_environment = {key: os.environ.get(key) for key in environment}
        try:
            os.environ["VAAK_MIGRATION_DB_PASSWORD"] = "test-migration-only-password-123"
            os.environ["VAAK_API_DB_PASSWORD"] = "test-api-only-password-123456789"
            await bootstrap(admin)
            async with admin.engine.begin() as conn:
                # PG16 grants a role creator ADMIN without INHERIT/SET. Simulate
                # that grant for existing fixed roles; never drop or re-create them.
                await conn.exec_driver_sql(
                    f"CREATE ROLE {operator} LOGIN CREATEROLE NOSUPERUSER NOCREATEDB PASSWORD '{operator_password}'"
                )
                await conn.exec_driver_sql(
                    f"GRANT vaak_migrator, vaak_api TO {operator} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE"
                )
            role_created = True
            async with admin.engine.connect() as conn:
                conn = await conn.execution_options(isolation_level="AUTOCOMMIT")
                # The generated database is isolated from all other test data and
                # owned by our non-superuser, matching a hosted database operator.
                await conn.exec_driver_sql(f"CREATE DATABASE {isolated_database} OWNER {operator}")
            database_created = True
            async with operator_store.engine.connect() as conn:
                self.assertFalse(
                    await conn.scalar(
                        sa.text("SELECT rolsuper FROM pg_roles WHERE rolname=current_user")
                    )
                )
                self.assertFalse(
                    await conn.scalar(
                        sa.text("SELECT pg_has_role(current_user, 'vaak_migrator', 'USAGE')")
                    )
                )
            await bootstrap(operator_store)
            migration_url = database.set(
                database=isolated_database,
                username="vaak_migrator",
                password=os.environ["VAAK_MIGRATION_DB_PASSWORD"],
            ).render_as_string(hide_password=False)
            os.environ["DATABASE_URL"] = migration_url
            await asyncio.to_thread(command.upgrade, Config("alembic.ini"), "head")
            await bootstrap(operator_store)
            async with operator_store.engine.connect() as conn:
                self.assertTrue(
                    await conn.scalar(
                        sa.text("SELECT pg_has_role(current_user, 'vaak_migrator', 'USAGE')")
                    )
                )
                self.assertFalse(
                    await conn.scalar(
                        sa.text("SELECT pg_has_role('vaak_api', 'vaak_migrator', 'MEMBER')")
                    )
                )
                self.assertFalse(
                    await conn.scalar(
                        sa.text(
                            "SELECT has_table_privilege('vaak_api', 'wallet_entries', 'UPDATE')"
                        )
                    )
                )
                self.assertTrue(
                    await conn.scalar(
                        sa.text(
                            "SELECT has_table_privilege('vaak_api', 'wallet_entries', 'INSERT')"
                        )
                    )
                )
        finally:
            await operator_store.engine.dispose()
            try:
                if database_created:
                    async with admin.engine.connect() as conn:
                        conn = await conn.execution_options(isolation_level="AUTOCOMMIT")
                        # Only this unique database is removed. FORCE also closes
                        # a migration connection left behind if the fixture fails.
                        await conn.exec_driver_sql(
                            f"DROP DATABASE {isolated_database} WITH (FORCE)"
                        )
                if role_created:
                    async with admin.engine.begin() as conn:
                        await conn.exec_driver_sql(f"DROP ROLE {operator}")
            finally:
                await admin.engine.dispose()
                for key, value in previous_environment.items():
                    if value is None:
                        os.environ.pop(key, None)
                    else:
                        os.environ[key] = value

    async def test_initial_migration_readiness_and_model_parity(self):
        # Never let a mistyped CI/developer URL drop a deployed schema.
        """Prove migration readiness, table parity, and restricted API database privileges."""
        url = os.environ["TEST_DATABASE_URL"]
        database = make_url(url)
        if database.host not in ("localhost", "127.0.0.1", "::1") or not database.database.endswith(
            "_test"
        ):
            raise RuntimeError("Refusing destructive tests: use a local database ending _test")
        asyncio.get_running_loop().slow_callback_duration = 5
        store = Database(Settings(database_url=url))
        client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=create_app(database=store)), base_url="http://test"
        )
        try:
            async with store.engine.begin() as conn:
                await conn.run_sync(metadata.drop_all)
                await conn.execute(sa.text("DROP TABLE IF EXISTS alembic_version"))
            self.assertEqual((await client.get("/health/ready")).status_code, 503)
            previous = os.environ.get("DATABASE_URL")
            migration_password = "test-migration-only-password-123"
            api_password = "test-api-only-password-123456789"
            os.environ["VAAK_MIGRATION_DB_PASSWORD"] = migration_password
            os.environ["VAAK_API_DB_PASSWORD"] = api_password
            await bootstrap(store)
            migration_url = database.set(
                username="vaak_migrator", password=migration_password
            ).render_as_string(hide_password=False)
            os.environ["DATABASE_URL"] = migration_url
            try:
                await asyncio.to_thread(command.upgrade, Config("alembic.ini"), "0001_managed")
                # A provider migration must preserve accounts and money already
                # written by the old app, while invalidating only browser attempts.
                preserved_user, preserved_entry = uuid.uuid4(), uuid.uuid4()
                async with store.engine.begin() as conn:
                    await conn.execute(
                        sa.insert(users).values(
                            id=preserved_user,
                            google_sub="migration-google-sub",
                            email="test@example.com",
                        )
                    )
                    await conn.execute(
                        sa.insert(wallets).values(user_id=preserved_user, balance_ms=7000)
                    )
                    await conn.execute(
                        sa.insert(entries).values(
                            id=preserved_entry,
                            user_id=preserved_user,
                            operation_key="migration-credit",
                            balance_delta_ms=7000,
                            reserved_delta_ms=0,
                            reason="migration check",
                        )
                    )
                    await conn.execute(
                        sa.text(
                            "INSERT INTO auth_attempts "
                            "(id,state_hash,nonce_hash,peer_hash,desktop_challenge,loopback_uri,expires_at) "
                            "VALUES (:id,:state,:nonce,:peer,:challenge,:uri,now()+interval '5 minutes')"
                        ),
                        {
                            "id": uuid.uuid4(),
                            "state": "s" * 64,
                            "nonce": "n" * 64,
                            "peer": "p" * 64,
                            "challenge": "c" * 43,
                            "uri": "http://127.0.0.1:49152/callback",
                        },
                    )
                await asyncio.to_thread(command.upgrade, Config("alembic.ini"), "0002_supabase")
                self.assertTrue(await store.is_ready())
                self.assertEqual((await client.get("/v1/billing/offer")).status_code, 404)
                store.settings.payments_enabled = True
                try:
                    self.assertFalse(await store.is_ready())
                finally:
                    store.settings.payments_enabled = False
                await asyncio.to_thread(command.upgrade, Config("alembic.ini"), "head")
                async with store.engine.connect() as conn:
                    self.assertEqual(
                        await conn.scalar(
                            sa.select(users.c.google_sub).where(users.c.id == preserved_user)
                        ),
                        "migration-google-sub",
                    )
                    self.assertEqual(
                        await conn.scalar(
                            sa.select(wallets.c.balance_ms).where(
                                wallets.c.user_id == preserved_user
                            )
                        ),
                        7000,
                    )
                    self.assertEqual(
                        await conn.scalar(
                            sa.select(entries.c.balance_delta_ms).where(
                                entries.c.id == preserved_entry
                            )
                        ),
                        7000,
                    )
                    self.assertEqual(
                        await conn.scalar(sa.text("SELECT count(*) FROM auth_attempts")), 0
                    )
            finally:
                if previous is None:
                    os.environ.pop("DATABASE_URL", None)
                else:
                    os.environ["DATABASE_URL"] = previous
            await bootstrap(store)
            self.assertEqual((await client.get("/health/ready")).json(), {"status": "ready"})
            async with store.engine.connect() as conn:
                differences = await conn.run_sync(
                    lambda sync: compare_metadata(MigrationContext.configure(sync), metadata)
                )
            self.assertEqual(differences, [])
            api_url = database.set(username="vaak_api", password=api_password).render_as_string(
                hide_password=False
            )
            api_store = Database(Settings(database_url=api_url))
            try:
                async with api_store.engine.connect() as conn:
                    self.assertEqual(
                        await conn.scalar(sa.text("SELECT version_num FROM alembic_version")),
                        SCHEMA_REVISION,
                    )
                for forbidden in (
                    "CREATE TABLE forbidden_api_ddl(id int)",
                    "UPDATE wallet_entries SET reason = 'changed'",
                    "DELETE FROM wallet_entries",
                    "UPDATE alembic_version SET version_num='wrong'",
                ):
                    with self.assertRaises(sa.exc.ProgrammingError):
                        async with api_store.engine.begin() as conn:
                            await conn.execute(sa.text(forbidden))
            finally:
                await api_store.engine.dispose()
        finally:
            await client.aclose()
            await store.engine.dispose()


class ConfigurationTests(unittest.TestCase):
    """Lock fail-closed startup and secret-redaction behavior."""

    def test_example_environment_starts_with_managed_disabled(self):
        """Keep the documented copy-and-run setup usable with empty optional values."""
        settings = Settings(_env_file=Path(".env.example"))
        self.assertFalse(settings.managed_enabled)
        self.assertIsNone(settings.daily_provider_budget_usd)

    def test_enablement_and_redirect_are_fail_closed(self):
        # A config typo must not enable payments, spend without a budget, or redirect OAuth off-origin.
        """Reject unsafe feature enablement or a callback outside the configured origin."""
        for config in (
            {"payments_enabled": True},
            {"managed_enabled": True},
            {"public_base_url": "http://evil.example"},
            {"supabase_url": "https://project.supabase.co"},
            {"supabase_publishable_key": "sb_publishable_test"},
            {
                "supabase_url": "http://project.supabase.co",
                "supabase_publishable_key": "sb_publishable_test",
            },
            {
                "supabase_url": "https://project.supabase.co/",
                "supabase_publishable_key": "sb_publishable_test",
            },
            {
                "supabase_url": "https://project.supabase.co?key=x",
                "supabase_publishable_key": "sb_publishable_test",
            },
            {
                "supabase_url": "https://project.supabase.co",
                "supabase_publishable_key": "sb_secret_private",
            },
            {"app_env": "production"},
        ):
            with self.assertRaises(ValueError):
                Settings(_env_file=None, **config)
        secret = "secret-must-never-appear-in-config-errors"
        with self.assertRaises(ValueError) as failure:
            Settings(_env_file=None, managed_enabled=True, groq_api_key=secret)
        self.assertNotIn(secret, str(failure.exception))
