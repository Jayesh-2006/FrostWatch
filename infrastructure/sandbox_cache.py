"""Isolated Frosty Finds cache probe. All writes stay in a throwaway in-memory repository."""

from dataclasses import replace
from datetime import datetime, timezone
from time import perf_counter

from demo_store.backend.app.config import Settings
from demo_store.backend.app.handler import create_service
from demo_store.backend.app.repository import LocalSQLiteRepository
from frostwatch.sandbox import CacheProbe
from frostwatch.workload import Workload


def probe_isolated_storefront(workload: Workload) -> CacheProbe:
    settings = replace(Settings.from_env(), workload_id=workload.workload_id, storage_backend="local",
                       local_db_path=":memory:", auto_seed_local=True, enable_dev_config_api=False,
                       enable_dev_diagnostics=False, config_cache_ttl_seconds=0)
    repository = LocalSQLiteRepository(":memory:")
    service = create_service(settings, repository)
    config = service.get_runtime_config()
    repository.update_config(workload.workload_id, expected_version=config.version,
                             fault_delay_ms=0, degraded_mode=True)
    snapshot = repository.get_catalog_snapshot()
    started = perf_counter()
    response = service.list_products(request_id="frostwatch-cache-probe")
    elapsed_ms = round((perf_counter() - started) * 1000, 3)
    served = (response.status_code == 200 and response.body.get("stale") is True
              and bool(response.body.get("products")))
    return CacheProbe(
        workload.workload_id, workload.fallback_capability, "isolated_storefront", datetime.now(timezone.utc),
        datetime.fromtimestamp(snapshot[1], timezone.utc) if snapshot else None,
        settings.catalog_cache_max_age_seconds, served, elapsed_ms,
    )

