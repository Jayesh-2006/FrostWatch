"""Domain models, error types, and crypto/time utilities for Frosty Finds."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal
import hashlib
import hmac
import secrets
from typing import Any


class StoreError(Exception):
    """Base error mapped cleanly to HTTP error responses."""

    def __init__(
        self,
        status_code: int,
        error_code: str,
        message: str,
        *,
        dependency_error: bool = False,
        dependency_latency_ms: float | None = None,
        session_id: str | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.error_code = error_code
        self.message = message
        self.dependency_error = dependency_error
        self.dependency_latency_ms = dependency_latency_ms
        self.session_id = session_id


class BadRequestError(StoreError):
    def __init__(
        self,
        message: str,
        error_code: str = "invalid_request",
        *,
        session_id: str | None = None,
    ) -> None:
        super().__init__(400, error_code, message, session_id=session_id)


class UnauthorizedError(StoreError):
    def __init__(self, message: str = "Authentication required", error_code: str = "unauthorized") -> None:
        super().__init__(401, error_code, message)


class ForbiddenError(StoreError):
    def __init__(self, message: str = "Forbidden", error_code: str = "forbidden") -> None:
        super().__init__(403, error_code, message)


class NotFoundError(StoreError):
    def __init__(
        self,
        message: str = "Resource not found",
        error_code: str = "not_found",
        *,
        session_id: str | None = None,
    ) -> None:
        super().__init__(404, error_code, message, session_id=session_id)


class ConflictError(StoreError):
    def __init__(
        self,
        message: str,
        error_code: str = "conflict",
        *,
        session_id: str | None = None,
    ) -> None:
        super().__init__(409, error_code, message, session_id=session_id)


class DependencyUnavailableError(StoreError):
    def __init__(
        self,
        message: str = "Authoritative store dependency is temporarily unavailable",
        error_code: str = "dependency_unavailable",
        *,
        dependency_latency_ms: float | None = None,
        session_id: str | None = None,
    ) -> None:
        super().__init__(
            503,
            error_code,
            message,
            dependency_error=True,
            dependency_latency_ms=dependency_latency_ms,
            session_id=session_id,
        )


@dataclass(frozen=True)
class RuntimeConfig:
    """Dynamic operational flags read from config table."""

    workload_id: str
    version: int = 0
    fault_delay_ms: int = 0
    degraded_mode: bool = False
    updated_at: str | None = None


@dataclass(frozen=True)
class SessionRecord:
    """Authenticated synthetic session metadata (token stored hashed)."""

    session_id: str
    user_id: str
    username: str
    display_name: str
    expires_at: str
    ttl_epoch: int


@dataclass
class RequestResult:
    """Normalized service response passed back through HTTP/Lambda wrapper."""

    status_code: int
    body: dict[str, Any]
    route_group: str
    dependency_latency_ms: float | None = None
    dependency_error: bool = False
    session_id: str | None = None
    login_success: bool | None = None
    cart_added: bool = False
    checkout_completed: bool = False
    degraded_mode: bool = False
    cache_age_seconds: float | None = None
    extra_headers: dict[str, str] = field(default_factory=dict)


def utc_now() -> datetime:
    """Return timezone-aware current UTC datetime."""
    return datetime.now(timezone.utc)


def utc_now_iso() -> str:
    """Return RFC3339 / ISO-8601 UTC timestamp string."""
    return utc_now().isoformat().replace("+00:00", "Z")


def parse_iso_utc(value: str) -> datetime:
    """Parse an ISO-8601 UTC string back into a timezone-aware datetime."""
    normalized = value.strip()
    if normalized.endswith("Z"):
        normalized = normalized[:-1] + "+00:00"
    dt = datetime.fromisoformat(normalized)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def decimal_to_native(obj: Any) -> Any:
    """Recursively convert DynamoDB Decimal values into int or float."""
    if isinstance(obj, Decimal):
        if obj % 1 == 0:
            return int(obj)
        return float(obj)
    if isinstance(obj, list):
        return [decimal_to_native(item) for item in obj]
    if isinstance(obj, dict):
        return {k: decimal_to_native(v) for k, v in obj.items()}
    return obj


def native_to_dynamodb(obj: Any) -> Any:
    """Recursively convert floats to Decimal for DynamoDB resource marshalling."""
    if isinstance(obj, float):
        return Decimal(str(obj))
    if isinstance(obj, list):
        return [native_to_dynamodb(item) for item in obj]
    if isinstance(obj, dict):
        return {k: native_to_dynamodb(v) for k, v in obj.items()}
    return obj


def hash_password(password: str, salt_hex: str) -> str:
    """Hash a demo user password using PBKDF2-HMAC-SHA256."""
    derived = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        bytes.fromhex(salt_hex),
        100_000,
    )
    return derived.hex()


def verify_password(password: str, salt_hex: str, expected_hash_hex: str) -> bool:
    """Verify password in constant time without storing or logging plaintext."""
    if not password or not salt_hex or not expected_hash_hex:
        return False
    candidate = hash_password(password, salt_hex)
    return hmac.compare_digest(candidate, expected_hash_hex)


def generate_synthetic_token() -> str:
    """Generate an opaque synthetic demo bearer token."""
    return f"ff_tok_{secrets.token_urlsafe(24)}"


def hash_token(token: str) -> str:
    """Compute SHA-256 hex digest of a bearer token for storage and lookup."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def derive_session_id(token_digest: str) -> str:
    """Derive a stable pseudonymous session identifier from a hashed token."""
    return f"sess_{token_digest[:12]}"
