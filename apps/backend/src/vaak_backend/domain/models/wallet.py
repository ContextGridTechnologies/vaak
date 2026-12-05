"""Wallet balance and immutable ledger table definitions; amounts use milliseconds."""

import uuid

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

from .base import metadata, timestamp

wallets = sa.Table(
    "wallet_accounts",
    metadata,
    sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), primary_key=True),
    sa.Column("balance_ms", sa.BigInteger, nullable=False, server_default="0"),
    sa.Column("reserved_ms", sa.BigInteger, nullable=False, server_default="0"),
    sa.Column("updated_at", timestamp, nullable=False, server_default=sa.func.now()),
    # A future refund may make balance signed; ordinary reserve never spends it.
    sa.CheckConstraint("reserved_ms >= 0", name="wallet_nonnegative_reserved"),
)

entries = sa.Table(
    "wallet_entries",
    metadata,
    sa.Column("id", UUID(as_uuid=True), primary_key=True, default=uuid.uuid4),
    sa.Column(
        "user_id",
        UUID(as_uuid=True),
        sa.ForeignKey("wallet_accounts.user_id"),
        nullable=False,
        index=True,
    ),
    sa.Column("operation_key", sa.Text, nullable=False, unique=True),
    sa.Column("balance_delta_ms", sa.BigInteger, nullable=False),
    sa.Column("reserved_delta_ms", sa.BigInteger, nullable=False),
    sa.Column("reason", sa.Text, nullable=False),
    sa.Column("created_at", timestamp, nullable=False, server_default=sa.func.now()),
    sa.CheckConstraint("balance_delta_ms <> 0 OR reserved_delta_ms <> 0", name="nonzero_entry"),
)
