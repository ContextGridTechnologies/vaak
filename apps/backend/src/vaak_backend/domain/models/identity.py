"""Account, OAuth handoff and rotating opaque-session table definitions."""

import uuid

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

from .base import metadata, timestamp

users = sa.Table(
    "users",
    metadata,
    sa.Column("id", UUID(as_uuid=True), primary_key=True, default=uuid.uuid4),
    sa.Column("google_sub", sa.Text, nullable=False, unique=True),
    sa.Column("email", sa.Text, nullable=False),
    sa.Column("display_name", sa.Text),
    sa.Column("status", sa.Text, nullable=False, server_default="active"),
    sa.Column("billing_hold", sa.Boolean, nullable=False, server_default=sa.false()),
    sa.Column("created_at", timestamp, nullable=False, server_default=sa.func.now()),
    sa.CheckConstraint("status IN ('active', 'disabled')", name="user_status"),
)

attempts = sa.Table(
    "auth_attempts",
    metadata,
    sa.Column("id", UUID(as_uuid=True), primary_key=True, default=uuid.uuid4),
    sa.Column("state_hash", sa.String(64), nullable=False, unique=True),
    sa.Column("provider_verifier", sa.String(64)),
    sa.Column("peer_hash", sa.String(64), nullable=False, index=True),
    sa.Column("desktop_challenge", sa.String(43), nullable=False),
    sa.Column("loopback_uri", sa.Text, nullable=False),
    sa.Column("expires_at", timestamp, nullable=False, index=True),
    sa.Column("callback_claimed_at", timestamp),
    sa.Column("handoff_hash", sa.String(64), unique=True),
    sa.Column("handoff_expires_at", timestamp),
    sa.Column("consumed_at", timestamp),
    sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), index=True),
    sa.Column("created_at", timestamp, nullable=False, server_default=sa.func.now()),
)

sessions = sa.Table(
    "auth_sessions",
    metadata,
    sa.Column("id", UUID(as_uuid=True), primary_key=True, default=uuid.uuid4),
    sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False, index=True),
    sa.Column("family_id", UUID(as_uuid=True), nullable=False, index=True),
    sa.Column("access_hash", sa.String(64), nullable=False, unique=True),
    sa.Column("refresh_hash", sa.String(64), nullable=False, unique=True),
    sa.Column("access_expires_at", timestamp, nullable=False),
    sa.Column("refresh_expires_at", timestamp, nullable=False, index=True),
    sa.Column("family_expires_at", timestamp, nullable=False),
    sa.Column("rotated_at", timestamp),
    sa.Column("revoked_at", timestamp),
    sa.Column("created_at", timestamp, nullable=False, server_default=sa.func.now()),
)
