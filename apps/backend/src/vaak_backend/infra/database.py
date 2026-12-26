"""Own the bounded async PostgreSQL pool; services own transaction boundaries."""

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import create_async_engine

from .config import SCHEMA_REVISION, Settings


class Database:
    """Share one engine without holding a connection across external HTTP calls."""

    def __init__(self, settings: Settings):
        self.settings = settings
        self.engine = create_async_engine(
            settings.database_url,
            pool_pre_ping=True,
            pool_size=5,
            max_overflow=0,
            hide_parameters=True,
        )

    async def is_ready(self) -> bool:
        """Check the deployed migration marker without creating or updating schema."""
        async with self.engine.connect() as conn:
            revision = (
                await conn.execute(sa.text("SELECT version_num FROM alembic_version"))
            ).scalar_one_or_none()
            # A bridge image can serve dictation before the additive billing migration.
            return revision == SCHEMA_REVISION or (
                revision == "0002_supabase"
                and not self.settings.dodo_api_key
                and not self.settings.payments_enabled
            )
