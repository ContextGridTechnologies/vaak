"""Single-dispatch request metadata, cost estimates and expiring transcript cache."""

import uuid

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

from .base import metadata, timestamp

requests = sa.Table(
    "transcription_requests",
    metadata,
    sa.Column("id", UUID(as_uuid=True), primary_key=True, default=uuid.uuid4),
    sa.Column("user_id", UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
    sa.Column("idempotency_key", UUID(as_uuid=True), nullable=False),
    sa.Column("fingerprint", sa.String(64), nullable=False),
    sa.Column("status", sa.Text, nullable=False),
    sa.Column("duration_ms", sa.BigInteger, nullable=False),
    sa.Column("planned_charge_ms", sa.BigInteger, nullable=False),
    sa.Column("charged_ms", sa.BigInteger, nullable=False, server_default="0"),
    sa.Column("estimated_cost_usd", sa.Numeric(18, 10), nullable=False),
    sa.Column("actual_cost_usd", sa.Numeric(18, 10)),
    sa.Column("dispatch_attempts", sa.Integer, nullable=False, server_default="1"),
    sa.Column("deadline_at", timestamp, nullable=False, index=True),
    sa.Column("result", JSONB),
    sa.Column("error_code", sa.Text),
    sa.Column("cache_expires_at", timestamp),
    sa.Column("finished_at", timestamp),
    sa.Column("created_at", timestamp, nullable=False, server_default=sa.func.now()),
    sa.UniqueConstraint("user_id", "idempotency_key", name="request_owner_key"),
    sa.CheckConstraint("duration_ms > 0 AND duration_ms <= 300000", name="request_duration"),
    sa.CheckConstraint(
        "planned_charge_ms >= duration_ms AND planned_charge_ms <= 300000 AND planned_charge_ms % 1000 = 0",
        name="planned_charge",
    ),
    sa.CheckConstraint(
        "charged_ms >= 0 AND charged_ms <= planned_charge_ms", name="request_charge"
    ),
    sa.CheckConstraint("dispatch_attempts = 1", name="single_dispatch"),
    sa.CheckConstraint(
        "status IN ('processing','succeeded','failed','expired')", name="request_status"
    ),
    sa.CheckConstraint(
        "estimated_cost_usd >= 0 AND (actual_cost_usd IS NULL OR actual_cost_usd >= 0)",
        name="request_cost",
    ),
)
sa.Index("request_owner_created", requests.c.user_id, requests.c.created_at, requests.c.id)
sa.Index("request_status_created", requests.c.status, requests.c.created_at)
sa.Index(
    "one_active_request_per_user",
    requests.c.user_id,
    unique=True,
    postgresql_where=requests.c.status == "processing",
)
