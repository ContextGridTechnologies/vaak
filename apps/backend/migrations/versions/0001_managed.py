"""Create the six initial managed-cloud tables; no legacy financial state exists.

This initial revision is deliberately self-contained so later model edits cannot
change what a fresh installation receives. Downgrade destroys pilot data.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql as pg

revision = "0001_managed"
down_revision = None
branch_labels = None
depends_on = None


def upgrade():
    """Create identity, OAuth, session, wallet, ledger, and request persistence."""
    op.create_table(
        "users",
        sa.Column("id", pg.UUID(as_uuid=True), primary_key=True),
        sa.Column("google_sub", sa.Text, nullable=False, unique=True),
        sa.Column("email", sa.Text, nullable=False),
        sa.Column("display_name", sa.Text),
        sa.Column("status", sa.Text, nullable=False, server_default="active"),
        sa.Column("billing_hold", sa.Boolean, nullable=False, server_default=sa.false()),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.CheckConstraint("status IN ('active','disabled')", name="user_status"),
    )
    op.create_table(
        "auth_attempts",
        sa.Column("id", pg.UUID(as_uuid=True), primary_key=True),
        sa.Column("state_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("nonce_hash", sa.String(64), nullable=False),
        sa.Column("peer_hash", sa.String(64), nullable=False),
        sa.Column("desktop_challenge", sa.String(43), nullable=False),
        sa.Column("loopback_uri", sa.Text, nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("callback_claimed_at", sa.DateTime(timezone=True)),
        sa.Column("handoff_hash", sa.String(64), unique=True),
        sa.Column("handoff_expires_at", sa.DateTime(timezone=True)),
        sa.Column("consumed_at", sa.DateTime(timezone=True)),
        sa.Column("user_id", pg.UUID(as_uuid=True), sa.ForeignKey("users.id")),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
    )
    op.create_index("ix_auth_attempts_expires_at", "auth_attempts", ["expires_at"])
    op.create_index("ix_auth_attempts_peer_hash", "auth_attempts", ["peer_hash"])
    op.create_index("ix_auth_attempts_user_id", "auth_attempts", ["user_id"])
    op.create_table(
        "auth_sessions",
        sa.Column("id", pg.UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", pg.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("family_id", pg.UUID(as_uuid=True), nullable=False),
        sa.Column("access_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("refresh_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("access_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("refresh_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("family_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("rotated_at", sa.DateTime(timezone=True)),
        sa.Column("revoked_at", sa.DateTime(timezone=True)),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
    )
    for column in ("user_id", "family_id", "refresh_expires_at"):
        op.create_index("ix_auth_sessions_" + column, "auth_sessions", [column])
    op.create_table(
        "wallet_accounts",
        sa.Column("user_id", pg.UUID(as_uuid=True), sa.ForeignKey("users.id"), primary_key=True),
        sa.Column("balance_ms", sa.BigInteger, nullable=False, server_default="0"),
        sa.Column("reserved_ms", sa.BigInteger, nullable=False, server_default="0"),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.CheckConstraint("reserved_ms >= 0", name="wallet_nonnegative_reserved"),
    )
    op.create_table(
        "wallet_entries",
        sa.Column("id", pg.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "user_id",
            pg.UUID(as_uuid=True),
            sa.ForeignKey("wallet_accounts.user_id"),
            nullable=False,
        ),
        sa.Column("operation_key", sa.Text, nullable=False, unique=True),
        sa.Column("balance_delta_ms", sa.BigInteger, nullable=False),
        sa.Column("reserved_delta_ms", sa.BigInteger, nullable=False),
        sa.Column("reason", sa.Text, nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.CheckConstraint("balance_delta_ms <> 0 OR reserved_delta_ms <> 0", name="nonzero_entry"),
    )
    op.create_index("ix_wallet_entries_user_id", "wallet_entries", ["user_id"])
    op.create_table(
        "transcription_requests",
        sa.Column("id", pg.UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", pg.UUID(as_uuid=True), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("idempotency_key", pg.UUID(as_uuid=True), nullable=False),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("status", sa.Text, nullable=False),
        sa.Column("duration_ms", sa.BigInteger, nullable=False),
        sa.Column("planned_charge_ms", sa.BigInteger, nullable=False),
        sa.Column("charged_ms", sa.BigInteger, nullable=False, server_default="0"),
        sa.Column("estimated_cost_usd", sa.Numeric(18, 10), nullable=False),
        sa.Column("actual_cost_usd", sa.Numeric(18, 10)),
        sa.Column("dispatch_attempts", sa.Integer, nullable=False, server_default="1"),
        sa.Column("deadline_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("result", pg.JSONB),
        sa.Column("error_code", sa.Text),
        sa.Column("cache_expires_at", sa.DateTime(timezone=True)),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.UniqueConstraint("user_id", "idempotency_key", name="request_owner_key"),
        sa.CheckConstraint("duration_ms > 0 AND duration_ms <= 300000", name="request_duration"),
        sa.CheckConstraint(
            "charged_ms >= 0 AND charged_ms <= planned_charge_ms", name="request_charge"
        ),
        sa.CheckConstraint(
            "planned_charge_ms >= duration_ms AND planned_charge_ms <= 300000 AND planned_charge_ms % 1000 = 0",
            name="planned_charge",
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
    op.create_index(
        "ix_transcription_requests_deadline_at", "transcription_requests", ["deadline_at"]
    )
    op.create_index(
        "request_owner_created", "transcription_requests", ["user_id", "created_at", "id"]
    )
    op.create_index("request_status_created", "transcription_requests", ["status", "created_at"])
    op.create_index(
        "one_active_request_per_user",
        "transcription_requests",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("status = 'processing'"),
    )


def downgrade():
    """Drop initial pilot data only when the operator explicitly downgrades."""
    for table in (
        "transcription_requests",
        "wallet_entries",
        "wallet_accounts",
        "auth_sessions",
        "auth_attempts",
        "users",
    ):
        op.drop_table(table)
