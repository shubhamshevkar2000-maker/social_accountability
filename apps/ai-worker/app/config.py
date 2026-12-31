"""Validated runtime configuration for the CivicPulse AI worker service."""

from __future__ import annotations

import re

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

_CREDENTIAL_URL_RE = re.compile(r"([a-z][a-z0-9+.-]*://[^:\s/]+:)([^@\s/]+)(@)", re.IGNORECASE)
_TOKEN_PARAM_RE = re.compile(
    r"((?:[?&]|\b)(?:token|key|apikey|password|secret)=)([^&\s]+)",
    re.IGNORECASE,
)
_GOOGLE_API_KEY_RE = re.compile(r"(?:AIza|AQ\.)[0-9A-Za-z\-_.]{10,}")


def sanitize_error_message(message: str, max_length: int = 500) -> str:
    """Redacts URL credentials, token params, and API keys before logging or storing errors."""
    redacted = _CREDENTIAL_URL_RE.sub(r"\1***\3", message)
    redacted = _TOKEN_PARAM_RE.sub(r"\1***", redacted)
    redacted = _GOOGLE_API_KEY_RE.sub("***", redacted)
    return redacted[:max_length]


class WorkerConfig(BaseSettings):
    """Environment-backed settings (docs/02 §8, docs/04 AI-001/AI-002/AI-022–024)."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        populate_by_name=True,
    )

    database_url: SecretStr | None = Field(default=None, alias="DATABASE_URL")
    supabase_url: str | None = Field(default=None, alias="SUPABASE_URL")
    supabase_service_role_key: SecretStr | None = Field(
        default=None, alias="SUPABASE_SERVICE_ROLE_KEY"
    )
    gemini_api_key: SecretStr | None = Field(default=None, alias="GEMINI_API_KEY")
    gemini_model: str = Field(default="gemini-3.5-flash-lite", min_length=1, alias="GEMINI_MODEL")
    embedding_model: str = Field(
        default="gemini-embedding-2", min_length=1, alias="EMBEDDING_MODEL"
    )
    gemini_timeout_s: float = Field(default=30.0, ge=5.0, le=120.0)
    ai_max_rpm: int = Field(default=15, ge=1, le=10_000, alias="AI_MAX_RPM")
    ai_daily_budget_usd: float = Field(
        default=5.0, ge=0.0, le=10_000.0, alias="AI_DAILY_BUDGET_USD"
    )
    ai_input_cost_per_million_usd: float = Field(
        default=0.10, ge=0.0, alias="AI_INPUT_COST_PER_MILLION_USD"
    )
    ai_output_cost_per_million_usd: float = Field(
        default=0.40, ge=0.0, alias="AI_OUTPUT_COST_PER_MILLION_USD"
    )
    expo_access_token: SecretStr | None = Field(default=None, alias="EXPO_ACCESS_TOKEN")
    redis_url: SecretStr = Field(default=SecretStr("redis://127.0.0.1:6379"), alias="REDIS_URL")
    arq_poll_delay_s: float = Field(default=2.0, ge=2.0, le=5.0, alias="ARQ_POLL_DELAY_S")
    outbox_poll_interval_s: float = Field(default=2.0, ge=0.5, le=30.0)
    outbox_batch_size: int = Field(default=20, ge=1, le=100)
    outbox_stuck_enqueued_seconds: int = Field(default=300, ge=30, le=3600)
    outbox_max_attempts: int = Field(default=4, ge=1, le=10)
    outbox_redis_retry_delay_s: float = Field(default=5.0, ge=1.0, le=60.0)
    worker_max_jobs: int = Field(default=4, ge=1, le=16)
    job_timeout_s: int = Field(default=30, ge=5, le=120)
    log_level: str = Field(default="INFO", alias="LOG_LEVEL")
    enable_relay: bool = Field(default=True, alias="ENABLE_OUTBOX_RELAY")

    def get_database_url(self) -> str | None:
        return self.database_url.get_secret_value() if self.database_url is not None else None

    def get_supabase_url(self) -> str | None:
        return self.supabase_url.rstrip("/") if self.supabase_url else None

    def get_supabase_service_role_key(self) -> str | None:
        return (
            self.supabase_service_role_key.get_secret_value()
            if self.supabase_service_role_key is not None
            else None
        )

    def get_gemini_api_key(self) -> str | None:
        return (
            self.gemini_api_key.get_secret_value() if self.gemini_api_key is not None else None
        )

    def get_expo_access_token(self) -> str | None:
        return (
            self.expo_access_token.get_secret_value()
            if self.expo_access_token is not None
            else None
        )

    def get_redis_url(self) -> str:
        return self.redis_url.get_secret_value()


def load_config() -> WorkerConfig:
    """Loads and validates worker settings from environment variables."""
    return WorkerConfig()
