"""Evaluate measured traffic and shopper health after propagation."""

from dataclasses import dataclass
from datetime import datetime, timedelta
from math import isfinite


PROPAGATION = timedelta(seconds=60)
MAX_VERIFICATION_AGE = timedelta(minutes=3)


@dataclass(frozen=True)
class Measurements:
    start: str
    end: str
    collected_at: str
    source: str
    target_binding: str
    complete: bool
    scoped_requests: int
    app_requests: int
    app_5xx: int
    suspicious_requests: int | None
    owned_rule_blocks: int
    cached_reads: int
    scoped_p95_ms: float | None
    shopper_probes: int = 0
    successful_shopper_probes: int = 0
    scope: str | None = None
    owned_rule: str | None = None

    def usable(self, source: str, binding: str, now: datetime, earliest: datetime) -> bool:
        counts = (self.scoped_requests, self.app_requests, self.app_5xx, self.owned_rule_blocks,
                  self.cached_reads, self.shopper_probes, self.successful_shopper_probes)
        try:
            start, end, collected = map(datetime.fromisoformat, (self.start, self.end, self.collected_at))
            return (
                self.source == source and self.target_binding == binding and self.complete is True
                and earliest <= start < end and end - start == timedelta(minutes=1)
                and end <= collected <= now and now - end <= MAX_VERIFICATION_AGE
                and all(type(count) is int and count >= 0 for count in counts)
                and 5 <= self.scoped_requests <= self.app_requests and self.app_5xx <= self.app_requests
                and self.cached_reads <= self.scoped_requests
                and self.successful_shopper_probes <= self.shopper_probes
                and (self.suspicious_requests is None or type(self.suspicious_requests) is int
                     and 0 <= self.suspicious_requests <= self.scoped_requests)
                and (self.scoped_p95_ms is None or type(self.scoped_p95_ms) in (int, float)
                     and isfinite(self.scoped_p95_ms) and self.scoped_p95_ms >= 0)
            )
        except (TypeError, ValueError):
            return False


def compare(kind: str, before: Measurements, after: Measurements) -> tuple[str, str]:
    if (after.shopper_probes != after.successful_shopper_probes
            or after.app_5xx / after.app_requests > before.app_5xx / before.app_requests + .03):
        return "regression", "shopper_probe_or_app_health_regression"
    if after.shopper_probes < 3:
        return "waiting", "insufficient_shopper_probes"
    if kind == "waf_rate_limit":
        if (after.owned_rule_blocks > 0 and before.suspicious_requests is not None
                and after.suspicious_requests is not None
                and after.suspicious_requests < before.suspicious_requests):
            return "recovered", "owned_rule_blocked_and_suspicious_app_traffic_fell"
    elif (kind == "enable_cached_reads" and after.cached_reads >= 5
          and before.scoped_p95_ms is not None and after.scoped_p95_ms is not None
          and before.scoped_p95_ms - after.scoped_p95_ms >= 100
          and after.scoped_p95_ms <= before.scoped_p95_ms * .8):
        return "recovered", "fresh_cached_reads_and_catalog_latency_fell"
    return "waiting", "mitigation_benefit_unconfirmed"
