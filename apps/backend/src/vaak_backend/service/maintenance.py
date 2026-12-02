"""Scheduled cleanup of expired holds, session families and cached transcripts."""

from datetime import timedelta

import sqlalchemy as sa

from vaak_backend.domain.clock import now
from vaak_backend.domain.models import attempts, requests, sessions
from vaak_backend.infra.database import Database

from .transcription import TranscriptionService


class MaintenanceService:
    """Expire abandoned reservations through the same atomic settlement service."""

    def __init__(self, database: Database, transcriptions: TranscriptionService):
        self.engine = database.engine
        self.transcriptions = transcriptions

    async def expire(self):
        """Release abandoned holds and erase expired handoffs, sessions, and text."""
        async with self.engine.connect() as conn:
            ids = (
                (
                    await conn.execute(
                        sa.select(requests.c.id).where(
                            requests.c.status == "processing",
                            requests.c.deadline_at < now() - timedelta(seconds=30),
                        )
                    )
                )
                .scalars()
                .all()
            )
        for request_id in ids:
            await self.transcriptions.finish(request_id, None, "reservation_expired")
        async with self.engine.begin() as conn:
            await conn.execute(
                sa.delete(attempts).where(attempts.c.expires_at < now() - timedelta(minutes=1))
            )
            # Keep consumed refresh hashes until the entire family expires, so an
            # attacker cannot evade replay detection by waiting for cleanup.
            await conn.execute(sa.delete(sessions).where(sessions.c.family_expires_at <= now()))
            await conn.execute(
                sa.update(requests)
                .where(requests.c.cache_expires_at < now())
                .values(result=None, cache_expires_at=None)
            )
        return len(ids)
