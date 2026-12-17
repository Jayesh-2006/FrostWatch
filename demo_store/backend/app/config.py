"""Environment configuration and settings loader for Frosty Finds."""

from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path


def _parse_bool(raw: str | None, default: bool = False) -> bool:
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _parse_origins(raw: str | None) -> tuple[str, ...]:
    if not raw or not raw.strip():
        return ("*",)
    parts = [item.strip().rstrip("/") for item in raw.split(",") if item.strip()]
    return tuple(parts) if parts else ("*",)


@dataclass(frozen=True)
class Settings:
    """Application settings sourced strictly from environment variables."""

    workload_id: str
    storage_backend: str
    app_table_name: str
    app_config_table_name: str
    aws_region: str | None
    dynamodb_endpoint_url: str | None
    local_db_path: str
    cors_allowed_origins: tuple[str, ...]
    config_cache_ttl_seconds: float
    catalog_cache_max_age_seconds: int
    dependency_timeout_ms: int
    max_fault_delay_ms: int
    session_ttl_seconds: int
    allow_demo_client_id_header: bool
    enable_dev_config_api: bool
    dev_control_token: str
    enable_dev_diagnostics: bool
    auto_seed_local: bool

    @classmethod
    def from_env(cls) -> "Settings":
        app_table = os.getenv("APP_TABLE_NAME", "").strip()
        explicit_backend = os.getenv("STORAGE_BACKEND", "").strip().lower()
        if explicit_backend in {"local", "dynamodb"}:
            storage_backend = explicit_backend
        else:
            storage_backend = "dynamodb" if app_table else "local"

        default_local_db = str(Path(__file__).resolve().parent.parent / ".local_store.db")

        return cls(
            workload_id=os.getenv("WORKLOAD_ID", "frosty-finds").strip() or "frosty-finds",
            storage_backend=storage_backend,
            app_table_name=app_table,
            app_config_table_name=os.getenv("APP_CONFIG_TABLE_NAME", "").strip(),
            aws_region=(os.getenv("AWS_REGION") or os.getenv("AWS_DEFAULT_REGION") or "").strip() or None,
            dynamodb_endpoint_url=os.getenv("DYNAMODB_ENDPOINT_URL", "").strip() or None,
            local_db_path=os.getenv("LOCAL_DB_PATH", "").strip() or default_local_db,
            cors_allowed_origins=_parse_origins(os.getenv("CORS_ALLOWED_ORIGINS")),
            config_cache_ttl_seconds=max(0.0, float(os.getenv("CONFIG_CACHE_TTL_SECONDS", "1.0"))),
            catalog_cache_max_age_seconds=max(1, int(os.getenv("CATALOG_CACHE_MAX_AGE_SECONDS", "3600"))),
            dependency_timeout_ms=max(100, int(os.getenv("DEPENDENCY_TIMEOUT_MS", "3000"))),
            max_fault_delay_ms=max(0, int(os.getenv("MAX_FAULT_DELAY_MS", "10000"))),
            session_ttl_seconds=max(60, int(os.getenv("SESSION_TTL_SECONDS", "86400"))),
            allow_demo_client_id_header=_parse_bool(os.getenv("ALLOW_DEMO_CLIENT_ID_HEADER"), default=True),
            enable_dev_config_api=_parse_bool(os.getenv("ENABLE_DEV_CONFIG_API"), default=False),
            dev_control_token=os.getenv("DEV_CONTROL_TOKEN", "").strip(),
            enable_dev_diagnostics=_parse_bool(os.getenv("ENABLE_DEV_DIAGNOSTICS"), default=False),
            auto_seed_local=_parse_bool(os.getenv("AUTO_SEED_LOCAL"), default=True),
        )
