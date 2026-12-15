from functools import lru_cache

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """All runtime configuration comes from environment variables (Vercel env vars in prod, .env locally)."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_env: str = "development"
    app_url: str = "http://localhost:5173"

    # Neon Postgres (EU region). Local dev and tests fall back to SQLite.
    database_url: str = "sqlite:///./keepsake-dev.db"

    stripe_secret_key: str = ""
    stripe_webhook_secret: str = ""
    stripe_price_event_pass: str = ""
    stripe_price_ai_credits: str = ""
    ai_credits_pack_size: int = 0

    # HMAC key for login codes, emails and IPs at rest.
    auth_secret: str = ""
    session_ttl_days: int = 30

    resend_api_key: str = ""
    email_sender_address: str = ""
    email_sender_name: str = "Keepsake"

    anthropic_api_key: str = ""
    anthropic_model: str = "claude-sonnet-5-5"

    # Set by Vercel at runtime, e.g. "fra1". Shown on /api/health so the EU region is visible.
    vercel_region: str = Field(default="local", alias="VERCEL_REGION")


@lru_cache
def get_settings() -> Settings:
    return Settings()
