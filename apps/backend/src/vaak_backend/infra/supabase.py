"""Exchange Supabase PKCE codes and read server-verified Google identity.

Only the configured HTTPS project is contacted. Provider tokens are temporary
server memory; desktop receives Vaak's own revocable opaque credentials.
"""

import httpx

from vaak_backend.domain.errors import DomainError

from .config import Settings


async def google_identity(
    http: httpx.AsyncClient, settings: Settings, code: str, verifier: str
) -> dict:
    """Resolve a Google subject through Supabase, never mutable user_metadata."""
    headers = {"apikey": settings.supabase_publishable_key}
    try:
        response = await http.post(
            settings.supabase_url + "/auth/v1/token",
            params={"grant_type": "pkce"},
            json={"auth_code": code, "code_verifier": verifier},
            headers=headers,
            timeout=15,
            follow_redirects=False,
        )
        response.raise_for_status()
        token = response.json()["access_token"]
        if not isinstance(token, str) or not token:
            raise ValueError("Missing Supabase token")
        # Fetch the authenticated user from Auth itself. The token response's
        # user payload and user-editable metadata are not our identity source.
        response = await http.get(
            settings.supabase_url + "/auth/v1/user",
            headers={**headers, "Authorization": "Bearer " + token},
            timeout=15,
            follow_redirects=False,
        )
        response.raise_for_status()
        user = response.json()
        identities = [
            identity for identity in user["identities"] if identity["provider"] == "google"
        ]
        if len(identities) != 1:
            raise ValueError("Expected one Google identity")
        identity = identities[0]
        claims = identity["identity_data"]
        if (
            identity["user_id"] != user["id"]
            or identity["id"] != claims["sub"]
            or claims.get("email_verified") is not True
            or not isinstance(claims["sub"], str)
            or not 1 <= len(claims["sub"]) <= 255
            or not isinstance(claims["email"], str)
            or not 3 <= len(claims["email"]) <= 320
            or "@" not in claims["email"]
            or (
                claims.get("name") is not None
                and (not isinstance(claims["name"], str) or len(claims["name"]) > 200)
            )
        ):
            raise ValueError("Invalid Google identity")
        return claims
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        # Do not reflect OAuth codes, tokens, provider bodies or query URLs.
        # A failed exchange consumes the attempt; retry means starting login again.
        raise DomainError(
            401, "google_login_failed", "Google identity could not be verified; sign in again"
        ) from exc
