"""Explicit operator-only PostgreSQL role provisioning, never called by HTTP."""

import json
import os

import sqlalchemy as sa

from .database import Database


async def bootstrap(database: Database):
    """Create fixed migration/API roles using an administrator connection.

    Called explicitly before and after migration. Passwords come from environment
    variables, never CLI arguments or committed files. This command is not exposed
    by HTTP and normal API credentials cannot run its privileged DDL.
    """
    secrets = {
        "vaak_migrator": os.environ.get("VAAK_MIGRATION_DB_PASSWORD", ""),
        "vaak_api": os.environ.get("VAAK_API_DB_PASSWORD", ""),
    }
    if any(len(value) < 20 for value in secrets.values()):
        raise ValueError(
            "VAAK_MIGRATION_DB_PASSWORD and VAAK_API_DB_PASSWORD must contain at least 20 characters"
        )
    async with database.engine.begin() as conn:
        for role, password in secrets.items():
            exists = await conn.scalar(
                sa.text("SELECT 1 FROM pg_roles WHERE rolname = :role"), {"role": role}
            )
            if not exists:
                await conn.execute(
                    sa.text(
                        f"CREATE ROLE {role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT"
                    )
                )
            # PostgreSQL's own format quotes the secret as a SQL literal. Role
            # identifiers are fixed constants, not shell/client-controlled input.
            statement = await conn.scalar(
                sa.text(
                    "SELECT format('ALTER ROLE %I PASSWORD %L', CAST(:role AS text), CAST(:password AS text))"
                ),
                {"role": role, "password": password},
            )
            try:
                await conn.exec_driver_sql(statement)
            except Exception:
                # SQLAlchemy includes SQL text in exception strings. This one
                # statement contains a password, so never chain its raw error.
                raise RuntimeError("Database role password update failed") from None
        # PostgreSQL 16 role creators get ADMIN without inherited privileges.
        # The private operator must inherit the migration role to administer its
        # default/object grants; this never gives the API migration privileges.
        await conn.execute(sa.text("GRANT vaak_migrator TO CURRENT_USER WITH INHERIT TRUE"))
        database = await conn.scalar(sa.text("SELECT current_database()"))
        statement = await conn.scalar(
            sa.text(
                "SELECT format('GRANT CONNECT ON DATABASE %I TO vaak_migrator, vaak_api', CAST(:database AS text))"
            ),
            {"database": database},
        )
        await conn.exec_driver_sql(statement)
        await conn.execute(sa.text("REVOKE CREATE ON SCHEMA public FROM PUBLIC"))
        await conn.execute(sa.text("GRANT USAGE, CREATE ON SCHEMA public TO vaak_migrator"))
        await conn.execute(sa.text("GRANT USAGE ON SCHEMA public TO vaak_api"))
        await conn.execute(
            sa.text(
                "ALTER DEFAULT PRIVILEGES FOR ROLE vaak_migrator IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO vaak_api"
            )
        )
        # Re-run after migrations to restrict immutable audit entries and the
        # schema marker. API has DML only and never owns tables or the schema.
        if await conn.scalar(sa.text("SELECT to_regclass('public.wallet_entries') IS NOT NULL")):
            await conn.execute(
                sa.text(
                    "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO vaak_api"
                )
            )
            await conn.execute(sa.text("REVOKE UPDATE, DELETE ON wallet_entries FROM vaak_api"))
            await conn.execute(sa.text("REVOKE DELETE ON users, wallet_accounts FROM vaak_api"))
            if await conn.scalar(
                sa.text("SELECT to_regclass('public.billing_orders') IS NOT NULL")
            ):
                await conn.execute(
                    sa.text("REVOKE DELETE ON billing_orders, billing_events FROM vaak_api")
                )
            await conn.execute(sa.text("REVOKE ALL ON alembic_version FROM vaak_api"))
            await conn.execute(sa.text("GRANT SELECT ON alembic_version TO vaak_api"))
    print(json.dumps({"roles": ["vaak_migrator", "vaak_api"], "database": database}))
