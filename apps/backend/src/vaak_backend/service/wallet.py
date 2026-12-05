"""Atomic wallet mutations and reconciliation, shared by API and operator commands.

The account lock must be acquired before every ledger write. No provider call
occurs while a financial transaction holds that lock.
"""

import uuid

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert

from vaak_backend.domain.clock import now
from vaak_backend.domain.errors import DomainError
from vaak_backend.domain.models import entries, users, wallets
from vaak_backend.domain.policy import PRICE
from vaak_backend.infra.database import Database


class WalletService:
    """Own auditable credit grants and account-locked ledger operations."""

    def __init__(self, database: Database):
        self.engine = database.engine

    async def lock_account(self, conn, user_id):
        """Create or lock the wallet within the caller's transaction before any mutation."""
        await conn.execute(insert(wallets).values(user_id=user_id).on_conflict_do_nothing())
        return (
            (
                await conn.execute(
                    sa.select(wallets).where(wallets.c.user_id == user_id).with_for_update()
                )
            )
            .mappings()
            .one()
        )

    async def apply_entry(self, conn, user_id, key, balance, reserved, reason):
        """Apply an immutable operation once; conflicting reuse must roll back the transaction."""
        existing = (
            (await conn.execute(sa.select(entries).where(entries.c.operation_key == key)))
            .mappings()
            .first()
        )
        if existing:
            if (
                existing["user_id"],
                existing["balance_delta_ms"],
                existing["reserved_delta_ms"],
                existing["reason"],
            ) != (user_id, balance, reserved, reason):
                raise DomainError(
                    409, "reference_conflict", "Ledger reference already has different terms"
                )
            return False
        await conn.execute(
            insert(entries).values(
                user_id=user_id,
                operation_key=key,
                balance_delta_ms=balance,
                reserved_delta_ms=reserved,
                reason=reason,
            )
        )
        await conn.execute(
            sa.update(wallets)
            .where(wallets.c.user_id == user_id)
            .values(
                balance_ms=wallets.c.balance_ms + balance,
                reserved_ms=wallets.c.reserved_ms + reserved,
                updated_at=now(),
            )
        )
        return True

    async def grant(self, user_id: uuid.UUID, credit_ms: int, reference: str, reason: str):
        """Grant auditable test credit exactly once for a caller-supplied reference."""
        if (
            not isinstance(credit_ms, int)
            or not 0 < credit_ms <= 30_000_000
            or not 1 <= len(reference.strip()) <= 200
            or not 1 <= len(reason.strip()) <= 500
        ):
            raise ValueError(
                "Credit must be 1..30000000 ms; reference 1..200 and reason 1..500 characters"
            )
        async with self.engine.begin() as conn:
            await self.lock_account(conn, user_id)
            return await self.apply_entry(conn, user_id, "grant:" + reference, credit_ms, 0, reason)

    async def wallet(self, user_id):
        """Return ms balances; available credit excludes all in-flight reservations."""
        async with self.engine.begin() as conn:
            account = await self.lock_account(conn, user_id)
            return {
                "balanceMs": account["balance_ms"],
                "reservedMs": account["reserved_ms"],
                "availableMs": max(0, account["balance_ms"] - account["reserved_ms"]),
                "price": PRICE,
            }

    async def reconcile(self):
        """Return wallet/ledger mismatches without silently changing financial state."""
        async with self.engine.begin() as conn:
            # Read a consistent ledger snapshot while mutations are excluded by
            # wallet row locks, so an in-flight settlement cannot create a false hold.
            await conn.execute(
                sa.select(wallets.c.user_id).order_by(wallets.c.user_id).with_for_update()
            )
            totals = (
                sa.select(
                    entries.c.user_id,
                    sa.func.sum(entries.c.balance_delta_ms).label("balance"),
                    sa.func.sum(entries.c.reserved_delta_ms).label("reserved"),
                )
                .group_by(entries.c.user_id)
                .subquery()
            )
            rows = (
                (
                    await conn.execute(
                        sa.select(wallets.c.user_id)
                        .outerjoin(totals, wallets.c.user_id == totals.c.user_id)
                        .where(
                            sa.or_(
                                wallets.c.balance_ms != sa.func.coalesce(totals.c.balance, 0),
                                wallets.c.reserved_ms != sa.func.coalesce(totals.c.reserved, 0),
                            )
                        )
                    )
                )
                .scalars()
                .all()
            )
            if rows:
                # Durable admission hold protects an inconsistent account without
                # silently rewriting balances or destroying the audit evidence.
                await conn.execute(
                    sa.update(users).where(users.c.id.in_(rows)).values(billing_hold=True)
                )
            return [str(user_id) for user_id in rows]
