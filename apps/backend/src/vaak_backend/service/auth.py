"""Supabase Google handoff and opaque session lifecycle for native desktop accounts.

OAuth state is claimed before external exchange; handoff consumption and
session issuance commit together. Raw provider secrets never reach desktop.
"""

import base64
import hashlib
import secrets
import uuid
from datetime import timedelta
from urllib.parse import urlencode

import httpx
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert

from vaak_backend.domain.clock import now
from vaak_backend.domain.errors import DomainError, InvalidSessionError
from vaak_backend.domain.models import attempts, sessions, users
from vaak_backend.infra.database import Database
from vaak_backend.infra.security import digest
from vaak_backend.infra.supabase import google_identity

from .wallet import WalletService


class AuthService:
    """Authenticate accounts and serialize session-family changes in PostgreSQL."""

    def __init__(
        self, database: Database, wallet: WalletService, http: httpx.AsyncClient | None = None
    ):
        self.engine = database.engine
        self.settings = database.settings
        self.wallet = wallet
        self.http = http

    async def issue_session(self, user_id, conn=None, family_id=None, family_expires=None):
        """Issue opaque 15-minute access and 30-day rotating refresh credentials."""
        if conn is None:
            async with self.engine.begin() as transaction:
                return await self.issue_session(user_id, transaction, family_id, family_expires)
        access, refresh = secrets.token_urlsafe(32), secrets.token_urlsafe(48)
        expires = family_expires or now() + timedelta(days=30)
        await conn.execute(
            insert(sessions).values(
                user_id=user_id,
                family_id=family_id or uuid.uuid4(),
                access_hash=digest(access),
                refresh_hash=digest(refresh),
                access_expires_at=now() + timedelta(minutes=15),
                refresh_expires_at=expires,
                family_expires_at=expires,
            )
        )
        return {"accessToken": access, "refreshToken": refresh, "expiresIn": 900}

    async def refresh(self, token):
        """Rotate once; replay permanently revokes every credential in the family."""
        response = None
        rejection = "unknown"
        async with self.engine.begin() as conn:
            # Serialize all rotations/logout in a family, including concurrent replay.
            row = (
                (
                    await conn.execute(
                        sa.select(sessions).where(sessions.c.refresh_hash == digest(token))
                    )
                )
                .mappings()
                .first()
            )
            if row:
                await conn.execute(
                    sa.select(users.c.id).where(users.c.id == row["user_id"]).with_for_update()
                )
                row = (
                    (
                        await conn.execute(
                            sa.select(sessions).where(sessions.c.id == row["id"]).with_for_update()
                        )
                    )
                    .mappings()
                    .one()
                )
                user_status = await conn.scalar(
                    sa.select(users.c.status).where(users.c.id == row["user_id"])
                )
                if row["rotated_at"]:
                    rejection = "reused"
                elif row["revoked_at"]:
                    rejection = "revoked"
                elif row["refresh_expires_at"] <= now():
                    rejection = "expired"
                elif user_status != "active":
                    rejection = "inactive"
                else:
                    rejection = None
                if rejection:
                    await conn.execute(
                        sa.update(sessions)
                        .where(sessions.c.family_id == row["family_id"])
                        .values(revoked_at=now())
                    )
                else:
                    await conn.execute(
                        sa.update(sessions)
                        .where(sessions.c.id == row["id"])
                        .values(rotated_at=now(), revoked_at=now())
                    )
                    response = await self.issue_session(
                        row["user_id"], conn, row["family_id"], row["family_expires_at"]
                    )
        # Raise after commit so replay revocation is durable, not rolled back.
        if response is None:
            raise InvalidSessionError("refresh", rejection)
        return response

    async def authenticate(self, token):
        """Resolve the bearer secret and active account without trusting client IDs."""
        async with self.engine.begin() as conn:
            row = (
                (
                    await conn.execute(
                        sa.select(users, sessions.c.family_id)
                        .join(sessions, users.c.id == sessions.c.user_id)
                        .where(
                            sessions.c.access_hash == digest(token),
                            sessions.c.access_expires_at > now(),
                            sessions.c.family_expires_at > now(),
                            sessions.c.revoked_at.is_(None),
                            users.c.status == "active",
                        )
                    )
                )
                .mappings()
                .first()
            )
            if row is None:
                raise InvalidSessionError("access", "invalid")
            return dict(row)

    async def logout(self, user):
        """Revoke the current session family, including rotated refresh tokens."""
        async with self.engine.begin() as conn:
            await conn.execute(
                sa.select(users.c.id).where(users.c.id == user["id"]).with_for_update()
            )
            await conn.execute(
                sa.update(sessions)
                .where(sessions.c.family_id == user["family_id"])
                .values(revoked_at=now())
            )

    async def google_start(self, desktop_challenge: str, loopback_uri: str, peer: str):
        """Bind a browser authorization request to one native PKCE challenge."""
        if not self.settings.supabase_url or not self.settings.supabase_publishable_key:
            raise DomainError(503, "login_unavailable", "Google login is not configured", True)
        state, provider_verifier, flow = (
            secrets.token_urlsafe(32),
            secrets.token_urlsafe(32),
            uuid.uuid4(),
        )
        peer_hash = digest(peer)
        async with self.engine.begin() as conn:
            # A socket-peer hash bounds unauthenticated writes without trusting
            # spoofable X-Forwarded-For. A shared proxy may reduce login capacity.
            await conn.execute(sa.text("SELECT pg_advisory_xact_lock(724203112)"))
            await conn.execute(
                sa.delete(attempts).where(attempts.c.expires_at < now() - timedelta(minutes=1))
            )
            recent = await conn.scalar(
                sa.select(sa.func.count())
                .select_from(attempts)
                .where(
                    attempts.c.peer_hash == peer_hash,
                    attempts.c.created_at > now() - timedelta(minutes=1),
                )
            )
            outstanding = await conn.scalar(
                sa.select(sa.func.count())
                .select_from(attempts)
                .where(attempts.c.expires_at > now(), attempts.c.consumed_at.is_(None))
            )
            if recent >= 10 or outstanding >= 1000:
                raise DomainError(429, "login_rate_limit", "Too many login attempts", True, 60)
            await conn.execute(
                insert(attempts).values(
                    id=flow,
                    state_hash=digest(state),
                    # Supabase needs this secret for code exchange. It never leaves
                    # the server and is erased when the callback is claimed.
                    provider_verifier=provider_verifier,
                    peer_hash=peer_hash,
                    desktop_challenge=desktop_challenge,
                    loopback_uri=loopback_uri,
                    expires_at=now() + timedelta(minutes=5),
                )
            )
        query = urlencode(
            {
                "provider": "google",
                "redirect_to": (
                    self.settings.public_base_url
                    + "/v1/auth/google/callback?"
                    + urlencode({"state": state})
                ),
                # Separate proofs bind Supabase to this backend and the handoff
                # to desktop. Neither side receives the other side's verifier.
                "code_challenge": base64.urlsafe_b64encode(
                    hashlib.sha256(provider_verifier.encode()).digest()
                )
                .rstrip(b"=")
                .decode(),
                "code_challenge_method": "s256",
            }
        )
        return {
            "flowId": str(flow),
            "state": state,
            "authorizationUrl": self.settings.supabase_url + "/auth/v1/authorize?" + query,
        }

    async def google_callback(self, state: str, code: str, error: str):
        """Verify Supabase's Google identity and issue a PKCE-bound native handoff."""
        # Claim state before external HTTP. Concurrent callbacks cannot exchange
        # the same Supabase code or issue two native handoffs.
        async with self.engine.begin() as conn:
            attempt = (
                (
                    await conn.execute(
                        sa.select(attempts)
                        .where(attempts.c.state_hash == digest(state))
                        .with_for_update()
                    )
                )
                .mappings()
                .first()
            )
            if not attempt or attempt["expires_at"] <= now() or attempt["callback_claimed_at"]:
                raise DomainError(400, "invalid_oauth_state", "Login expired or state is invalid")
            await conn.execute(
                sa.update(attempts)
                .where(attempts.c.id == attempt["id"])
                .values(callback_claimed_at=now(), provider_verifier=None)
            )
        if error or not code or len(code) > 4096:
            raise DomainError(401, "google_login_failed", "Google login was not completed")
        # The state transaction is committed before provider HTTP so no DB
        # connection stays pinned while Supabase exchanges or verifies tokens.
        claims = await google_identity(self.http, self.settings, code, attempt["provider_verifier"])
        handoff = secrets.token_urlsafe(32)
        async with self.engine.begin() as conn:
            # Subject is immutable identity. Email changes update profile only and
            # never link a different Google account to an existing user.
            user_id = await conn.scalar(
                insert(users)
                .values(
                    google_sub=claims["sub"], email=claims["email"], display_name=claims.get("name")
                )
                .on_conflict_do_update(
                    index_elements=[users.c.google_sub],
                    set_={"email": claims["email"], "display_name": claims.get("name")},
                )
                .returning(users.c.id)
            )
            await self.wallet.lock_account(conn, user_id)
            await conn.execute(
                sa.update(attempts)
                .where(attempts.c.id == attempt["id"])
                .values(
                    user_id=user_id,
                    handoff_hash=digest(handoff),
                    handoff_expires_at=now() + timedelta(seconds=60),
                )
            )
        query = urlencode({"flowId": str(attempt["id"]), "state": state, "handoffCode": handoff})
        return attempt["loopback_uri"] + "?" + query

    async def google_exchange(self, flow_id: uuid.UUID, handoff_code: str, verifier: str):
        """Consume one handoff and issue Vaak credentials inside one transaction."""
        proof = (
            base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
            .rstrip(b"=")
            .decode()
        )
        async with self.engine.begin() as conn:
            attempt = (
                (
                    await conn.execute(
                        sa.select(attempts).where(attempts.c.id == flow_id).with_for_update()
                    )
                )
                .mappings()
                .first()
            )
            if (
                not attempt
                or attempt["consumed_at"]
                or not attempt["handoff_expires_at"]
                or attempt["handoff_expires_at"] <= now()
                or not secrets.compare_digest(attempt["handoff_hash"] or "", digest(handoff_code))
                or not secrets.compare_digest(attempt["desktop_challenge"], proof)
            ):
                raise DomainError(
                    401, "invalid_handoff", "Login handoff expired or could not be verified"
                )
            status = await conn.scalar(
                sa.select(users.c.status).where(users.c.id == attempt["user_id"])
            )
            if status != "active":
                raise DomainError(401, "account_disabled", "This account is disabled")
            await conn.execute(
                sa.update(attempts)
                .where(attempts.c.id == flow_id)
                .values(consumed_at=now(), handoff_hash=None)
            )
            return await self.issue_session(attempt["user_id"], conn)
