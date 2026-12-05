"""Native OAuth request validation and public account/session response contracts."""

import uuid
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, field_validator

from .common import APIModel


class StartBody(APIModel):
    """Validate the native handoff binding before starting the browser flow."""

    desktop_challenge: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    loopback_uri: str

    @field_validator("loopback_uri")
    @classmethod
    def loopback(cls, value):
        """Permit literal IPv4 loopback only, preventing open redirect abuse."""
        try:
            uri = urlsplit(value)
            if (
                uri.scheme != "http"
                or uri.hostname != "127.0.0.1"
                or not uri.port
                or not 1024 <= uri.port <= 65535
                or uri.path != "/callback"
                or uri.query
                or uri.fragment
                or uri.username
                or uri.password
            ):
                raise ValueError("Invalid loopback URI")
            if value != f"http://127.0.0.1:{uri.port}/callback":
                raise ValueError("Invalid loopback URI")
        except ValueError as exc:
            raise ValueError("Expected http://127.0.0.1:<1024..65535>/callback") from exc
        return value


class ExchangeBody(APIModel):
    """Require the flow ID, one-use handoff, and RFC 7636 native verifier."""

    flow_id: uuid.UUID
    handoff_code: str = Field(min_length=20, max_length=200)
    verifier: str = Field(pattern=r"^[A-Za-z0-9._~-]{43,128}$")


class RefreshBody(APIModel):
    """Accept only the opaque Vaak refresh secret."""

    refresh_token: str = Field(min_length=20, max_length=200)


class LoginStart(APIModel):
    """Return browser authorization coordinates without Google credentials."""

    flow_id: uuid.UUID
    state: str
    authorization_url: str


class Tokens(APIModel):
    """Deliver opaque Vaak credentials once after exchange or refresh."""

    access_token: str
    refresh_token: str
    expires_in: int


class AccountProfile(APIModel):
    """Expose account identity without session-family or billing internals."""

    id: uuid.UUID
    email: str
    display_name: str | None
    status: Literal["active", "disabled"]


class SignedOut(APIModel):
    """Acknowledge revocation without returning any credential."""

    status: Literal["signed_out"]
