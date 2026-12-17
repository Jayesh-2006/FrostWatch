"""AWS packaging adapter for gateway correlation on the demo's request logger."""

import json
import logging
from contextvars import ContextVar
from dataclasses import replace
from datetime import datetime, timezone
from time import perf_counter

from app.handler import get_default_service, lambda_handler
from app.models import RuntimeConfig, StoreError
from app.service import StoreService


gateway_id = ContextVar("gateway_id", default=None)


class GatewayCorrelation(logging.Filter):
    def filter(self, record):
        request = gateway_id.get()
        if request:
            try:
                event = json.loads(record.getMessage())
            except ValueError:
                return True
            if isinstance(event, dict) and event.get("event_type") == "request":
                event["gateway_request_id"] = request
                record.msg = json.dumps(event, separators=(",", ":"))
                record.args = ()
        return True


logging.getLogger("frosty_finds.telemetry").addFilter(GatewayCorrelation())


def probe_cache():
    """Invoke the storefront cache code with a repository that cannot write."""
    workload = get_default_service()
    started = perf_counter()
    snapshot = workload.repo.get_catalog_snapshot()

    class ReadOnlyCache:
        def get_config(self, workload_id):
            return RuntimeConfig(workload_id=workload_id, degraded_mode=True)

        def get_catalog_snapshot(self):
            return snapshot

    settings = replace(workload.settings, auto_seed_local=False, enable_dev_diagnostics=False)
    service = StoreService(settings, ReadOnlyCache())
    try:
        result = service.list_products(request_id="frostwatch-private-cache-probe")
        served = result.status_code == 200 and result.body["stale"] is True and bool(result.body["products"])
    except StoreError:
        served = False
    return {"workload_id": workload.settings.workload_id, "checked_at": datetime.now(timezone.utc).isoformat(),
            "snapshot_epoch": snapshot[1] if snapshot else None,
            "max_age_seconds": workload.settings.catalog_cache_max_age_seconds,
            "served": served, "read_ms": round((perf_counter() - started) * 1000, 3)}


def handler(event, context):
    if event == {"frostwatch_probe": "cache"}:
        return probe_cache()
    request_context = event.get("requestContext") or {}
    token = gateway_id.set(request_context.get("extendedRequestId") or request_context.get("requestId"))
    try:
        return lambda_handler(event, context)
    finally:
        gateway_id.reset(token)
