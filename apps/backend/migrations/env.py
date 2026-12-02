"""Run migrations with the migration role's DATABASE_URL, never the API role."""

import asyncio

from alembic import context
from sqlalchemy.ext.asyncio import create_async_engine

from vaak_backend.domain.models import metadata
from vaak_backend.infra.config import Settings


def migrate(connection):
    """Apply versioned DDL in the caller's transaction."""
    context.configure(connection=connection, target_metadata=metadata)
    with context.begin_transaction():
        context.run_migrations()


async def online():
    """Create a short-lived migration connection using server configuration."""
    engine = create_async_engine(Settings().database_url)
    async with engine.connect() as connection:
        await connection.run_sync(migrate)
    await engine.dispose()


if context.is_offline_mode():
    context.configure(url=Settings().database_url, target_metadata=metadata, literal_binds=True)
    with context.begin_transaction():
        context.run_migrations()
else:
    asyncio.run(online())
