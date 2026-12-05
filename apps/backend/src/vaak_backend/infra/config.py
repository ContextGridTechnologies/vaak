"""Validate server-only configuration; payments remain disabled in this pilot."""

from decimal import Decimal
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

SCHEMA_REVISION = "0002_supabase"


class Settings(BaseSettings):
    """Read deployment settings without exposing provider credentials to clients."""

    model_config = SettingsConfigDict(
        env_file=".env", env_ignore_empty=True, extra="ignore", hide_input_in_errors=True
    )
    app_env: str = "development"
    public_base_url: str = "http://127.0.0.1:8000"
    database_url: str = "postgresql+asyncpg://vaak:vaak@127.0.0.1:5432/vaak"
    supabase_url: str = ""
    supabase_publishable_key: str = ""
    groq_api_key: str = ""
    assemblyai_api_key: str = ""
    managed_concurrency_limit: int = Field(default=2, ge=1, le=20)
    managed_enabled: bool = False
    payments_enabled: bool = False
    pilot_user_ids: str = ""
    daily_provider_budget_usd: Decimal | None = None

    @model_validator(mode="after")
    def validate_enablement(self):
        """Fail startup when enablement could produce unbounded provider spending."""
        if self.payments_enabled:
            raise ValueError("Payments are not implemented; PAYMENTS_ENABLED must remain false")
        if (
            self.daily_provider_budget_usd is not None
            and not self.daily_provider_budget_usd.is_finite()
        ):
            raise ValueError("DAILY_PROVIDER_BUDGET_USD must be finite")
        if self.managed_enabled and (
            not (self.groq_api_key or self.assemblyai_api_key)
            or self.daily_provider_budget_usd is None
            or self.daily_provider_budget_usd <= 0
        ):
            raise ValueError(
                "Managed mode requires a speech provider key and positive DAILY_PROVIDER_BUDGET_USD"
            )
        self.pilot_ids()
        base = urlsplit(self.public_base_url)
        if (
            base.query
            or base.fragment
            or base.username
            or base.password
            or base.path not in ("", "/")
            or not base.hostname
        ):
            raise ValueError("PUBLIC_BASE_URL must be an origin")
        if self.public_base_url.endswith("/"):
            raise ValueError("PUBLIC_BASE_URL must not end with a slash")
        if base.scheme != "https" and not (
            self.app_env == "development" and base.scheme == "http" and base.hostname == "127.0.0.1"
        ):
            raise ValueError("HTTP is permitted only for development on literal 127.0.0.1")
        if bool(self.supabase_url) != bool(self.supabase_publishable_key):
            raise ValueError("SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY must be set together")
        if self.supabase_url:
            auth = urlsplit(self.supabase_url)
            if (
                auth.scheme != "https"
                or not auth.hostname
                or not auth.hostname.endswith(".supabase.co")
                or auth.port not in (None, 443)
                or auth.username
                or auth.password
                or auth.query
                or auth.fragment
                or auth.path
            ):
                raise ValueError(
                    "SUPABASE_URL must be a hosted HTTPS *.supabase.co origin without a trailing slash"
                )
            if not self.supabase_publishable_key.startswith("sb_publishable_"):
                raise ValueError(
                    "Use a Supabase publishable key, never a secret or service-role key"
                )
        return self

    def pilot_ids(self) -> set[UUID]:
        """Parse the explicit pilot allowlist; an empty list admits nobody."""
        return {UUID(value.strip()) for value in self.pilot_user_ids.split(",") if value.strip()}
