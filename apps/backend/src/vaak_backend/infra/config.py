"""Validate server-only configuration; hosted checkout is sandbox-only."""

import base64
from decimal import Decimal
from typing import Literal
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url

SCHEMA_REVISION = "0003_billing"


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
    dodo_mode: Literal["test"] = "test"
    dodo_api_key: SecretStr = SecretStr("")
    dodo_webhook_secret: SecretStr = SecretStr("")
    dodo_product_id: str = ""
    dodo_product_id_1100: str = ""
    dodo_product_id_2500: str = ""
    dodo_business_id: str = ""
    billing_allowed_countries: str = ""
    billing_pilot_user_ids: str = ""

    pilot_user_ids: str = ""
    daily_provider_budget_usd: Decimal | None = None

    def billing_ids(self):
        return {UUID(v.strip()) for v in self.billing_pilot_user_ids.split(",") if v.strip()}

    def billing_countries(self):
        return {v.strip().upper() for v in self.billing_allowed_countries.split(",") if v.strip()}

    @model_validator(mode="after")
    def validate_enablement(self):
        """Fail startup when enablement could produce unbounded provider spending."""
        if self.payments_enabled or self.dodo_api_key or self.dodo_webhook_secret:
            if (
                self.app_env != "development"
                or make_url(self.database_url).host not in {"localhost", "127.0.0.1", "::1"}
                or make_url(self.database_url).query
                or not (make_url(self.database_url).database or "").endswith("_sandbox")
                or urlsplit(self.public_base_url).hostname != "127.0.0.1"
            ):
                raise ValueError(
                    "Dodo Test Mode requires a dedicated loopback *_sandbox database and API"
                )
            if not all(
                (
                    self.dodo_api_key,
                    self.dodo_webhook_secret,
                    self.dodo_business_id,
                    self.dodo_product_id,
                )
            ):
                raise ValueError("Incomplete Dodo Test Mode configuration")
            products = [
                x
                for x in (
                    self.dodo_product_id,
                    self.dodo_product_id_1100,
                    self.dodo_product_id_2500,
                )
                if x
            ]
            if len(set(products)) != len(products) or any(x.strip() != x for x in products):
                raise ValueError("Each pack requires a distinct Dodo product ID")
            secret = self.dodo_webhook_secret.get_secret_value()
            raw = secret.removeprefix("whsec_")
            if not secret.startswith("whsec_") or not base64.b64decode(
                raw + "=" * (-len(raw) % 4), validate=True
            ):
                raise ValueError("Invalid Dodo signing secret")
            if self.payments_enabled and (
                not self.managed_enabled
                or not self.assemblyai_api_key
                or not self.billing_ids()
                or not self.billing_ids() <= self.pilot_ids()
                or not self.billing_countries()
                or not self.billing_countries() <= {"US", "GB", "CA", "AU", "DE", "FR"}
            ):
                raise ValueError("Specify supported USD test markets and eligible managed pilots")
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

    def managed_for(self, user_id: UUID) -> bool:
        return self.managed_enabled and user_id in self.pilot_ids()
