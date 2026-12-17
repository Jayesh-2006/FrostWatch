"""Held-out, offline telemetry with shopping sessions and independent burst traffic."""

import random
from datetime import datetime, timedelta
from types import SimpleNamespace
from uuid import UUID

from simulator.run import offline_requests


def shopper_minute(workload, start: datetime, rng: random.Random, customers: int, slow: bool) -> list[dict]:
    rows = []
    for _ in range(customers):
        client = f"fixture-{rng.getrandbits(64):016x}"
        when = rng.uniform(0, 35)
        journey = [("catalog", None), ("login", True), ("catalog", None)]
        if rng.random() < .2:
            journey.insert(1, ("login", False))
        if rng.random() < .5:
            journey.append(("cart", None))
            if rng.random() < .5:
                journey.append(("checkout", None))
        for route, login in journey:
            when += rng.uniform(.4, 2.4)
            dependency = rng.uniform(315, 490) if slow and route == "catalog" else rng.uniform(9, 30)
            rows.append({
                "event_type": "request", "schema_version": 1, "workload_id": workload.workload_id,
                "request_id": str(UUID(int=rng.getrandbits(128), version=4)),
                "timestamp": (start + timedelta(seconds=when)).isoformat(), "route_group": route,
                "method": "GET" if route == "catalog" else "POST", "status": 401 if login is False else 200,
                "latency_ms": round(dependency + rng.uniform(3, 11), 1),
                "dependency_latency_ms": round(dependency, 1), "client_id": client, "login_success": login,
                "cart_added": route == "cart", "checkout_completed": route == "checkout",
            })
    return rows


def journey_fixture(profile: str, workload, start: datetime, seed: int, baseline: bool) -> list[dict]:
    """Emit only ordinary request telemetry. Profile selection stays on the evaluation side."""
    rng = random.Random(seed)
    customers = 8 if baseline or profile != "flash" else 20
    rows = shopper_minute(workload, start, rng, customers, not baseline and profile == "slow")
    if baseline:
        return rows
    bursts = {"flood": [("flood", 46)], "scrape": [("scrape", 44)],
              "mixed": [("flood", 30), ("scrape", 32)]}
    for group, count in bursts.get(profile, []):
        telemetry, _ = offline_requests(SimpleNamespace(
            seed=rng.getrandbits(32), requests=count, profile_name=group,
        ), workload)
        for index, row in enumerate(telemetry):
            when = 6 + 23 * index / count + rng.uniform(0, .3)
            rows.append({**row, "timestamp": (start + timedelta(seconds=when)).isoformat()})
    return rows

