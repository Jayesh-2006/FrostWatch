"""Temporary REST proxy handler for infrastructure and telemetry smoke checks."""

import hashlib
import json
import os
import re
import time
from datetime import datetime, timezone


def handler(event, context):
    started = time.monotonic()
    request_context = event.get("requestContext") or {}
    request_id = request_context.get("requestId") or context.aws_request_id
    headers = {key.lower(): value for key, value in (event.get("headers") or {}).items()}
    client = headers.get("x-demo-client-id") or ""
    workload = os.environ["WORKLOAD_ID"]
    client_id = None
    if re.fullmatch(r"[A-Za-z0-9_-]{1,48}", client):
        client_id = hashlib.sha256(f"{workload}:{client}".encode()).hexdigest()[:24]

    method, path = event.get("httpMethod"), event.get("path")
    healthy = method == "GET" and path == "/health"
    status = 200 if healthy else 501
    body = {"ok": True, "placeholder": True} if healthy else {
        "error": "placeholder", "message": "Demo application integration is pending.",
        "request_id": request_id,
    }
    print(json.dumps({
        "event_type": "request", "schema_version": 1, "workload_id": workload,
        "request_id": request_id, "gateway_request_id": request_context.get("extendedRequestId") or request_id,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "route_group": "health" if healthy else "unknown", "method": method,
        "status": status, "latency_ms": round((time.monotonic() - started) * 1000, 3),
        "dependency_latency_ms": None, "dependency_error": False,
        "client_id": client_id, "login_success": None, "cart_added": False,
        "checkout_completed": False, "degraded_mode": False, "cache_age_seconds": None,
    }))
    return {"statusCode": status, "headers": {"Content-Type": "application/json",
                                               "X-Request-Id": request_id},
            "body": json.dumps(body)}
