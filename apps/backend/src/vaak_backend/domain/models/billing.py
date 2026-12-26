"""Single-pack hosted checkout and durable Dodo delivery state."""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

from .base import metadata, timestamp

orders = sa.Table(
    "billing_orders",
    metadata,
    sa.Column("id", UUID, primary_key=True),
    sa.Column("user_id", UUID, sa.ForeignKey("users.id"), nullable=False),
    sa.Column("request_key", UUID, nullable=False),
    sa.Column("business", sa.Text, nullable=False),
    sa.Column("mode", sa.Text, nullable=False),
    sa.Column("product", sa.Text, nullable=False),
    sa.Column("pack", sa.Text, nullable=False),
    sa.Column("country", sa.Text, nullable=False),
    sa.Column("currency", sa.Text, nullable=False),
    sa.Column("price", sa.Integer, nullable=False),
    sa.Column("units", sa.BigInteger, nullable=False),
    sa.Column("session_id", sa.Text),
    sa.Column("payment_id", sa.Text),
    sa.Column("invoice_id", sa.Text),
    sa.Column("gross", sa.Integer),
    sa.Column("tax", sa.Integer),
    sa.Column("refunded", sa.Integer, nullable=False, server_default="0"),
    sa.Column("status", sa.Text, nullable=False, server_default="pending"),
    sa.Column("created_at", timestamp, nullable=False, server_default=sa.func.now()),
    sa.Column("updated_at", timestamp, nullable=False, server_default=sa.func.now()),
    sa.Column("next_check", timestamp, nullable=False, server_default=sa.func.now()),
    sa.UniqueConstraint("user_id", "request_key"),
    sa.UniqueConstraint("mode", "business", "session_id"),
    sa.UniqueConstraint("mode", "business", "payment_id"),
    sa.CheckConstraint("status IN ('pending','credited','review','failed','refunded')"),
    sa.CheckConstraint("price > 0 AND units > 0 AND refunded BETWEEN 0 AND price"),
    sa.Index(
        "billing_pending_user", "user_id", unique=True, postgresql_where=sa.text("status='pending'")
    ),
)

events = sa.Table(
    "billing_events",
    metadata,
    sa.Column("mode", sa.Text, primary_key=True),
    sa.Column("business", sa.Text, primary_key=True),
    sa.Column("event_id", sa.Text, primary_key=True),
    sa.Column("kind", sa.Text, nullable=False),
    sa.Column("object_id", sa.Text, nullable=False),
    sa.Column("payment_id", sa.Text, nullable=False),
    sa.Column("received_at", timestamp, nullable=False, server_default=sa.func.now()),
    sa.Column("attempts", sa.Integer, nullable=False, server_default="0"),
    sa.Column("next_check", timestamp, nullable=False, server_default=sa.func.now()),
    sa.Column("processed_at", timestamp),
    sa.Index("billing_due_events", "next_check", postgresql_where=sa.text("processed_at IS NULL")),
)
