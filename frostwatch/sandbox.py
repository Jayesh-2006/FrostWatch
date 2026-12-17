from collections import Counter, defaultdict, deque
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from math import ceil, isfinite
from typing import Callable

from frostwatch.telemetry import Evidence, RequestEvent, percentile95
from frostwatch.watcher import evidence_blocks
from frostwatch.workload import Workload

RATE_WINDOW = timedelta(seconds=60)
COLLATERAL_LIMIT = .03
MIN_GENUINE_PROXY = 10
MIN_SCOPED_GENUINE_PROXY = 5
SANDBOX_SAMPLE_LIMIT = 100
MIN_RATE, MAX_RATE = 10, 100


@dataclass(frozen=True)
class CacheProbe:
    workload_id: str
    capability: str
    source: str
    checked_at: datetime
    snapshot_at: datetime | None
    max_age_seconds: int
    served_cached_read: bool
    read_ms: float | None


def scope_error(workload: Workload, proposal: dict) -> str | None:
    kind, scope = proposal.get("type"), proposal.get("route_group")
    params, ttl = proposal.get("parameters"), proposal.get("ttl_seconds")
    if (proposal.get("target_ref") != workload.workload_id or scope not in ("login", "catalog")
            or scope not in workload.routes or scope not in workload.allowed_mitigation_scopes
            or type(ttl) is not int or not 60 <= ttl <= 900
            or proposal.get("reversible") is not True or proposal.get("requires_approval") is not True):
        return "invalid_target_scope_or_ttl"
    if kind == "waf_rate_limit":
        if (not isinstance(params, dict) or set(params) != {"requests_per_minute", "aggregation"}
                or type(params["requests_per_minute"]) is not int
                or not MIN_RATE <= params["requests_per_minute"] <= MAX_RATE
                or params["aggregation"] != "source_ip"):
            return "invalid_rate_parameters"
    elif kind == "enable_cached_reads":
        if not workload.fallback_capability or scope != "catalog" or params != {"capability": workload.fallback_capability}:
            return "invalid_cache_capability"
    else:
        return "unsupported_action"
    return None


def outcome(result: dict, status: str, reason: str) -> dict:
    return {**result, "status": status, "reason": reason}


def _behavior_keys(row: RequestEvent) -> set[str]:
    return {key for key in (row.session_id, row.client_id) if key is not None}


def _genuine_keys(rows: list[RequestEvent]) -> set[str]:
    return {key for row in rows if row.login_success is True or row.cart_added or row.checkout_completed
            for key in _behavior_keys(row)}


def rate_draft_limit(evidence: Evidence, scope: str) -> int | None:
    """Allow headroom above observed legitimate per-source demand before sandboxing the draft."""
    start = datetime.fromisoformat(evidence.minutes[-1]["start"])
    end = datetime.fromisoformat(evidence.minutes[-1]["end"])
    synthetic = evidence.summary["coverage"].get("source") == "offline_fixture"
    recent = [row for bucket in evidence.samples.values() for row in bucket
              if row.source == "app" and start - RATE_WINDOW <= (row.edge_time or row.timestamp) < end]
    genuine = _genuine_keys(recent)
    legitimate = defaultdict(deque)
    all_counts = defaultdict(deque)
    peak, max_scoped_current = 0, 0
    for row in sorted(recent, key=lambda row: row.edge_time or row.timestamp):
        source = row.client_id if synthetic else row.edge_rate_key
        if row.route_group != scope or not source:
            continue
        stamp = row.edge_time or row.timestamp
        seen = all_counts[source]
        while seen and seen[0] <= stamp - RATE_WINDOW:
            seen.popleft()
        seen.append(stamp)
        if stamp >= start:
            max_scoped_current = max(max_scoped_current, len(seen))
        if _behavior_keys(row) & genuine:
            seen_legitimate = legitimate[source]
            while seen_legitimate and seen_legitimate[0] <= stamp - RATE_WINDOW:
                seen_legitimate.popleft()
            seen_legitimate.append(stamp)
            peak = max(peak, len(seen_legitimate))
    # The supported minimum bounds the draft when the observed baseline is sparse.
    # Sparse cohorts or collateral effects still prevent support at the sandbox gate.
    limit = max(MIN_RATE, ceil(peak * 1.25))
    return limit if limit <= MAX_RATE and limit < max_scoped_current else None


def replay_rate(workload: Workload, evidence: Evidence, scope: str, rate: int, result: dict) -> dict:
    start = datetime.fromisoformat(result["window"]["start"])
    end = datetime.fromisoformat(result["window"]["end"])
    warm = start - RATE_WINDOW
    coverage = evidence.summary["coverage"]
    synthetic = coverage.get("source") == "offline_fixture"
    key_source = "synthetic_client" if synthetic else coverage.get("rate_key_source")
    if key_source not in ("synthetic_client", "waf_observed_ip"):
        return outcome(result, "insufficient_evidence", "rate_identity_unavailable")

    # Edge and app timestamps can fall on opposite sides of a minute boundary.
    rows = [row for bucket in evidence.samples.values() for row in bucket
            if row.workload_id == workload.workload_id]
    app = [row for row in rows if row.source == "app"]
    def event_time(row: RequestEvent) -> datetime:
        return row.timestamp if synthetic else (row.edge_time or row.timestamp)
    def rate_key(row: RequestEvent) -> str | None:
        return row.client_id if synthetic else row.edge_rate_key

    recent = [row for row in app if warm <= event_time(row) < end]
    scoped = [row for row in recent if row.route_group == scope]
    current = [row for row in recent if event_time(row) >= start]
    result["coverage"].update(rate_key_source=key_source, scoped_samples=len(scoped),
                              scoped_samples_with_key=sum(rate_key(row) is not None for row in scoped),
                              observed_minute_samples=len(current))
    history_rows = evidence.minutes[-2:] if synthetic else evidence.minutes
    complete = all(item["observed_requests"] == len(evidence.samples.get(datetime.fromisoformat(item["start"]), []))
                   for item in history_rows)
    if (len(history_rows) < 2 or not complete or not scoped or any(not rate_key(row) for row in scoped)
            or (not synthetic and (coverage.get("waf_unjoined_allows") != 0
                                   or coverage.get("app_without_waf_match") != 0
                                   or evidence.summary.get("waf_terminated") != 0
                                   or any(row.edge_time is None for row in scoped)))):
        return outcome(result, "insufficient_evidence", "incomplete_timestamp_or_identity_history")

    # Proxies are about application behavior. WAF source identity is used only to group the rate rule.
    def behavior_key(row: RequestEvent) -> str | None:
        return row.session_id or row.client_id

    genuine = _genuine_keys(recent)
    failed = Counter(behavior_key(row) for row in recent if row.route_group == "login" and row.login_success is False)
    stats = defaultdict(deque)
    for row in sorted(scoped, key=event_time):
        if row.route_group == "catalog" and row.method == "GET" and behavior_key(row) is not None:
            stats[behavior_key(row)].append(event_time(row))
    repeated = {key for key, times in stats.items()
                if len(times) >= 10 and (times[-1] - times[0]).total_seconds() <= 3 * (len(times) - 1)}

    def proxy(row: RequestEvent) -> str:
        key = behavior_key(row)
        if _behavior_keys(row) & genuine:
            return "legitimate_proxy"
        if key is not None and (scope == "login" and row.login_success is False and failed[key] >= 5
                                or scope == "catalog" and row.method == "GET" and key in repeated):
            return "suspicious_proxy"
        return "unknown"

    histories = defaultdict(deque)
    marked = Counter()
    for row in sorted(scoped, key=event_time):
        stamp = event_time(row)
        seen = histories[rate_key(row)]
        while seen and seen[0] <= stamp - RATE_WINDOW:
            seen.popleft()
        seen.append(stamp)
        if stamp >= start and len(seen) > rate:
            marked[proxy(row)] += 1

    totals = Counter(proxy(row) for row in current)
    legit = totals["legitimate_proxy"]
    legit_in_scope = sum(row.route_group == scope and proxy(row) == "legitimate_proxy" for row in current)
    suspicious = totals["suspicious_proxy"]
    result["estimate"] = {
        "legitimate_proxy_n": legit, "legitimate_proxy_disrupted": marked["legitimate_proxy"],
        "legitimate_proxy_disruption_fraction": marked["legitimate_proxy"] / legit if legit else None,
        "scoped_legitimate_proxy_n": legit_in_scope,
        "scoped_legitimate_proxy_disruption_fraction": marked["legitimate_proxy"] / legit_in_scope
        if legit_in_scope else None,
        "suspicious_proxy_n": suspicious, "suspicious_proxy_reduced": marked["suspicious_proxy"],
        "suspicious_proxy_reduction_fraction": marked["suspicious_proxy"] / suspicious if suspicious else None,
        "unknown_n": totals["unknown"], "unknown_affected": marked["unknown"],
        "would_limit_total": sum(marked.values()),
    }
    if legit_in_scope and marked["legitimate_proxy"] / legit_in_scope >= COLLATERAL_LIMIT:
        return outcome(result, "rejected", "estimated_legitimate_disruption")
    if legit < MIN_GENUINE_PROXY or legit_in_scope < MIN_SCOPED_GENUINE_PROXY or marked["unknown"]:
        return outcome(result, "insufficient_evidence", "insufficient_behavioral_coverage")
    if not marked["suspicious_proxy"]:
        return outcome(result, "rejected", "no_estimated_suspicious_reduction")
    if synthetic:
        return outcome(result, "insufficient_evidence", "synthetic_identity_cannot_clear_source_ip_rule")
    return outcome(result, "supported", "estimated_reduction_within_sandbox_disruption_limit")


def assess_cache(workload: Workload, evidence: Evidence, proposal: dict, result: dict,
                 probe: CacheProbe | None, now: datetime) -> dict:
    if probe is None or probe.workload_id != workload.workload_id or probe.capability != workload.fallback_capability:
        return outcome(result, "insufficient_evidence", "cache_probe_missing_or_unbound")
    age = (now - probe.snapshot_at).total_seconds() if probe.snapshot_at is not None else None
    elapsed = (now - probe.checked_at).total_seconds()
    result["cache_observation"] = {
        "source": probe.source, "checked_at": probe.checked_at.isoformat(), "snapshot_age_seconds": age,
        "max_age_seconds": probe.max_age_seconds, "served_cached_read": probe.served_cached_read,
        "observed_read_ms": probe.read_ms,
        "fresh_for_candidate_ttl": age is not None and 0 <= age <= probe.max_age_seconds - proposal["ttl_seconds"],
    }
    if not 0 <= elapsed <= 300:
        return outcome(result, "insufficient_evidence", "cache_probe_outside_freshness_window")
    if (age is None or not 0 <= age or not probe.served_cached_read or probe.read_ms is None
            or not isfinite(probe.read_ms) or probe.read_ms < 0):
        return outcome(result, "rejected", "cache_unavailable_or_invalid")
    if not result["cache_observation"]["fresh_for_candidate_ttl"]:
        return outcome(result, "rejected", "cache_expires_during_candidate_ttl")

    start = datetime.fromisoformat(result["window"]["start"])
    sample = [row for row in evidence.samples.get(start, [])
              if row.workload_id == workload.workload_id and row.source == "app"
              and row.route_group == "catalog" and row.method == "GET" and not row.degraded_mode]
    dependency = [row.dependency_latency_ms for row in sample if row.dependency_latency_ms is not None]
    p95 = percentile95(dependency)
    baseline = evidence_blocks(evidence.minutes)[2]["metrics"]["baseline"]["dependency_p95_ms"]
    if len(dependency) < 5 or baseline is None or p95 < baseline + 100:
        return outcome(result, "insufficient_evidence", "dependency_relief_not_supported")
    result["estimate"] = {
        "catalog_read_sample_n": len(sample),
        "potential_live_dependency_reads_avoided_in_sample": len(dependency),
        "observed_dependency_p95_ms": p95,
        "baseline_dependency_p95_ms": baseline,
    }
    if probe.source != "owned_workload":
        return outcome(result, "insufficient_evidence", "isolated_probe_only")
    return outcome(result, "supported", "fresh_cache_and_observed_dependency_slowdown")


def validate_proposals(workload: Workload, evidence: Evidence, proposals: list[dict],
                       cache_probe: Callable[[], CacheProbe] | None = None) -> list[dict]:
    """Compare immutable drafts against one observation minute and its preceding history."""
    current = evidence.minutes[-1]
    coverage = evidence.summary["coverage"]
    probe = None
    probe_taken = False
    results = []
    for proposal in proposals:
        result = {
            "action_id": proposal["action_id"], "kind": "prediction",
            "method": {"waf_rate_limit": "rolling_rate_replay", "enable_cached_reads": "cache_eligibility"}.get(
                proposal["type"], "none"),
            "window": {"start": current["start"], "end": current["end"]},
            "coverage": {"sample_n": current["sample_n"], "observed_requests": current["observed_requests"]},
            "estimate": None, "cache_observation": None,
        }
        if proposal["type"] == "observe":
            result = outcome(result, "observe", "no_workload_change")
        elif error := scope_error(workload, proposal):
            result = outcome(result, "rejected", error)
        elif any(coverage.get(source, {}).get(key) for source in ("app", "waf")
                 for key in ("truncated", "malformed")):
            result = outcome(result, "insufficient_evidence", "source_truncated_or_malformed")
        elif proposal["type"] == "waf_rate_limit":
            result = replay_rate(workload, evidence, proposal["route_group"],
                                 proposal["parameters"]["requests_per_minute"], result)
        else:
            if not probe_taken and cache_probe:
                probe = cache_probe()
                probe_taken = True
            result = assess_cache(workload, evidence, proposal, result, probe, datetime.now(timezone.utc))
        results.append(result)
    return results

