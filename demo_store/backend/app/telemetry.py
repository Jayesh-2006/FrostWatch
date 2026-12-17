"""Structured JSON telemetry logging compliant with DEMO_APP_CONTRACT.md."""

from __future__ import annotations

import json
import logging
import re
import sys
from typing import Any

from .models import utc_now_iso

_CLIENT_ID_PATTERN = re.compile(r"^[A-Za-z0-9._:-]{1,64}$")


def _build_json_logger(name: str) -> logging.Logger:
    logger = logging.getLogger(name)
    if not logger.handlers:
        handler = logging.StreamHandler(sys.stdout)
        handler.setFormatter(logging.Formatter("%(message)s"))
        logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    logger.propagate = False
    return logger


_TELEMETRY_LOGGER = _build_json_logger("frosty_finds.telemetry")
_DIAGNOSTIC_LOGGER = _build_json_logger("frosty_finds.dev_diagnostics")


def sanitize_client_id(raw_value: str | None, *, allowed: bool) -> str | None:
    """Return a clean pseudonymous X-Demo-Client-ID or None when disallowed/invalid."""
    if not allowed or not raw_value:
        return None
    candidate = raw_value.strip()
    if _CLIENT_ID_PATTERN.match(candidate):
        return candidate
    return None


def emit_request_telemetry(
    *,
    workload_id: str,
    request_id: str,
    gateway_request_id: str | None,
    route_group: str,
    method: str,
    status: int,
    latency_ms: float,
    dependency_latency_ms: float | None,
    dependency_error: bool,
    client_id: str | None,
    session_id: str | None,
    login_success: bool | None,
    cart_added: bool,
    checkout_completed: bool,
    degraded_mode: bool,
    cache_age_seconds: float | None,
) -> dict[str, Any]:
    """Emit one sanitized JSON request telemetry record to CloudWatch/stdout."""
    event: dict[str, Any] = {
        "event_type": "request",
        "schema_version": 1,
        "workload_id": workload_id,
        "request_id": request_id,
        "gateway_request_id": gateway_request_id,
        "timestamp": utc_now_iso(),
        "route_group": route_group,
        "method": method,
        "status": int(status),
        "latency_ms": round(latency_ms, 3),
        "dependency_latency_ms": round(dependency_latency_ms, 3) if dependency_latency_ms is not None else None,
        "dependency_error": bool(dependency_error),
        "client_id": client_id,
        "session_id": session_id,
        "login_success": login_success,
        "cart_added": bool(cart_added),
        "checkout_completed": bool(checkout_completed),
        "degraded_mode": bool(degraded_mode),
        "cache_age_seconds": round(cache_age_seconds, 3) if cache_age_seconds is not None else None,
    }
    _TELEMETRY_LOGGER.info(json.dumps(event, separators=(",", ":")))
    return event


def emit_dev_diagnostic(
    *,
    enabled: bool,
    workload_id: str,
    request_id: str,
    route_group: str,
    raw_db_latency_ms: float | None,
    injected_delay_ms: int,
    fault_injected: bool,
) -> None:
    """Emit separate dev-only diagnostic timing outside the analyst request event."""
    if not enabled:
        return
    record = {
        "event_type": "dev_diagnostic",
        "schema_version": 1,
        "workload_id": workload_id,
        "request_id": request_id,
        "timestamp": utc_now_iso(),
        "route_group": route_group,
        "raw_db_latency_ms": round(raw_db_latency_ms, 3) if raw_db_latency_ms is not None else None,
        "injected_delay_ms": int(injected_delay_ms),
        "fault_injected": bool(fault_injected),
    }
    _DIAGNOSTIC_LOGGER.info(json.dumps(record, separators=(",", ":")))
