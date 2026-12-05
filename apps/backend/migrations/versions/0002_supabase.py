"""Replace direct-Google nonce hashes with temporary Supabase PKCE verifiers.

Accounts, wallets and Vaak sessions keep their identities and credentials.
In-flight browser logins must restart across upgrade or downgrade.
"""

from alembic import op

revision = "0002_supabase"
down_revision = "0001_managed"
branch_labels = None
depends_on = None


def upgrade():
    """Invalidate old browser attempts before changing their proof format."""
    # OAuth attempts are ephemeral; old nonce hashes cannot serve as verifiers.
    op.execute("DELETE FROM auth_attempts")
    op.alter_column(
        "auth_attempts", "nonce_hash", new_column_name="provider_verifier", nullable=True
    )


def downgrade():
    """Restore direct-Google proof storage without changing account or credit data."""
    # Supabase attempts cannot resume with the old Google callback implementation.
    op.execute("DELETE FROM auth_attempts")
    op.alter_column(
        "auth_attempts", "provider_verifier", new_column_name="nonce_hash", nullable=False
    )
