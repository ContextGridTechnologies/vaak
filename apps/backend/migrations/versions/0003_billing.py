"""Persist hosted checkout orders and signed webhook receipts."""

from alembic import op

revision = "0003_billing"
down_revision = "0002_supabase"


def upgrade():
    op.execute("""CREATE TABLE billing_orders (
    id UUID NOT NULL,
    user_id UUID NOT NULL,
    request_key UUID NOT NULL,
    business TEXT NOT NULL,
    mode TEXT NOT NULL,
    product TEXT NOT NULL,
    pack TEXT NOT NULL,
    country TEXT NOT NULL,
    currency TEXT NOT NULL,
    price INTEGER NOT NULL,
    units BIGINT NOT NULL,
    session_id TEXT,
    payment_id TEXT,
    invoice_id TEXT,
    gross INTEGER,
    tax INTEGER,
    refunded INTEGER DEFAULT '0' NOT NULL,
    status TEXT DEFAULT 'pending' NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    next_check TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (id),
    UNIQUE (user_id, request_key),
    UNIQUE (mode, business, session_id),
    UNIQUE (mode, business, payment_id),
    CHECK (status IN ('pending','credited','review','failed','refunded')),
    CHECK (price > 0 AND units > 0 AND refunded BETWEEN 0 AND price),
    FOREIGN KEY(user_id) REFERENCES users (id)
)""")
    op.execute(
        """CREATE UNIQUE INDEX billing_pending_user ON billing_orders (user_id) WHERE status='pending'"""
    )
    op.execute("""CREATE TABLE billing_events (
    mode TEXT NOT NULL,
    business TEXT NOT NULL,
    event_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    object_id TEXT NOT NULL,
    payment_id TEXT NOT NULL,
    received_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    attempts INTEGER DEFAULT '0' NOT NULL,
    next_check TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    processed_at TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (mode, business, event_id)
)""")
    op.execute(
        """CREATE INDEX billing_due_events ON billing_events (next_check) WHERE processed_at IS NULL"""
    )
    op.execute("""DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'vaak_api') THEN
            REVOKE DELETE ON billing_orders, billing_events FROM vaak_api;
        END IF;
    END $$""")


def downgrade():
    raise RuntimeError("Preserve billing history. Roll back the application, not the ledger.")
