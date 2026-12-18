"""Allowlisted incident evidence and the exact observations exposed to the Analyst."""
from dataclasses import dataclass, field
import json
from math import isfinite

from frostwatch.telemetry import Evidence
from frostwatch.watcher import Assessment, features

MAX_EVIDENCE_CHARS = 12_000
MAX_TOOL_RESULT_CHARS = 6_000

INITIAL_METRICS = {
    "traffic": ("requests", "distinct_clients", "app_p95_ms", "error_5xx_rate", "client_coverage", "top_client_share"),
    "login": ("requests", "login_failures", "login_outcomes", "login_failure_rate"),
    "catalog": ("requests", "top_client_share", "rapid_repeat_requests", "dependency_p95_ms", "dependency_latency_n"),
}
TRAFFIC_METRICS = (*INITIAL_METRICS["traffic"], "cart_adds",
                   "checkouts", "app_latency_n", "peak_requests_in_one_second")
ROUTE_METRICS = ("requests", "login_failures", "login_outcomes", "login_failure_rate", "distinct_clients",
                 "client_coverage", "top_client_share", "top_two_client_share", "rapid_repeat_requests",
                 "median_session_interval_s", "session_interval_n", "requests_from_failed_login_clients",
                 "app_p95_ms", "app_latency_n", "error_5xx_rate", "cart_adds", "checkouts")
DEPENDENCY_METRICS = ("dependency_p95_ms", "dependency_latency_n", "dependency_errors",
                      "app_p95_ms", "app_latency_n", "error_5xx_rate")
WAF_METRICS = ("waf_requests", "waf_terminated")
COVERAGE_METRICS = ("joined_app_waf", "app_without_waf_match", "waf_without_app_match",
                    "waf_unjoined_allows", "app_waf_scope_mismatches", "app_missing_request_id",
                    "waf_missing_request_id")

# A citation names a fixed comparison, never a mutable position in the tool history.
COMPARISONS = {
    "L1": ("login", ("login_failures",)),
    "C1": ("catalog", ("requests", "top_client_share", "rapid_repeat_requests")),
    "D1": ("catalog", ("dependency_p95_ms", "dependency_latency_n")),
    "T1": ("traffic", ("requests", "distinct_clients", "client_coverage", "top_client_share")),
}


def _numeric(value):
    return value if type(value) in (int, float) and isfinite(value) else None


def _encode(value) -> str:
    return json.dumps(value, separators=(",", ":"), allow_nan=False)


@dataclass
class InvestigationEvidence:
    evidence: Evidence
    assessment: Assessment
    available: dict[str, dict] = field(default_factory=dict, init=False)
    queries: list[str] = field(default_factory=list, init=False)
    chars: int = field(default=0, init=False)

    def _limitations(self, scope: str, metrics: dict) -> list[str]:
        coverage = self.evidence.summary["coverage"]
        result = []
        if any(coverage.get("app", {}).get(key) for key in ("truncated", "malformed")):
            result.append("app_collection_incomplete")
        if coverage.get("waf", {}).get("available") is False or coverage.get("source") == "offline_fixture":
            result.append("waf_unavailable")
        elif any(coverage.get("waf", {}).get(key) for key in ("truncated", "malformed")):
            result.append("waf_collection_incomplete")
        if coverage.get("late_events_possible"):
            result.append("late_events_possible")
        if coverage.get("replay", {}).get("rate_complete") is not True:
            result.append("rate_history_incomplete")
        if any(value is None for value in metrics["baseline"].values()):
            result.append("missing_baseline_metrics")
        if scope in {"login", "catalog"}:
            block = next(block for block in self.assessment.blocks if block["id"] == scope)
            client_coverage = block["metrics"]["current"]["client_coverage"]
            if client_coverage is None or client_coverage < .8:
                result.append("low_client_coverage")
        if scope == "catalog":
            block = next(block for block in self.assessment.blocks if block["id"] == scope)
            if any((block["metrics"][side]["dependency_latency_n"] or 0) < 5 for side in ("current", "baseline")):
                result.append("thin_dependency_samples")
        return result

    def _block(self, scope: str, keys: tuple[str, ...]) -> dict:
        block = next(block for block in self.assessment.blocks if block["id"] == scope)
        metrics = {side: {key: _numeric(block["metrics"][side].get(key)) for key in keys}
                   for side in ("current", "baseline")}
        return {"id": scope, "metrics": metrics, "limitations": self._limitations(scope, metrics)}

    def _publish(self, entries: list[dict], payload: dict, *, query: str | None = None) -> str:
        for entry in entries:
            entry["comparisons"] = {
                ref: list(keys) for ref, (scope, keys) in COMPARISONS.items()
                if scope == entry["id"] and all(key in entry["metrics"]["current"] for key in keys)
            }
        encoded = _encode(payload)
        if len(encoded) > MAX_TOOL_RESULT_CHARS or self.chars + len(encoded) > MAX_EVIDENCE_CHARS:
            raise ValueError("evidence_size_budget")
        for entry in entries:
            old = self.available.get(entry["id"], {})
            combined = {**old, **entry}
            combined["comparisons"] = {**old.get("comparisons", {}), **entry["comparisons"]}
            combined["metrics"] = {
                side: {**old.get("metrics", {}).get(side, {}), **entry["metrics"][side]}
                for side in ("current", "baseline")
            }
            combined["limitations"] = sorted(set(old.get("limitations", []) + entry["limitations"]))
            self.available[entry["id"]] = combined
        self.chars += len(encoded)
        if query is not None:
            self.queries.append(query)
        return encoded

    def initial(self) -> str:
        if self.available:
            raise ValueError("initial_evidence_already_provided")
        entries = [self._block(scope, keys) for scope, keys in INITIAL_METRICS.items()]
        current = self.evidence.minutes[-1]
        return self._publish(entries, {
            "observation": {"start": current["start"], "end": current["end"]},
            "healthy_baseline_minutes": len(self.assessment.baseline),
            "consecutive_anomaly_minutes": self.assessment.state["anomaly_streak"],
            "watcher_signals": self.assessment.signals,
            "watcher_hypotheses": self.assessment.hypotheses,
            "competing_hypotheses": ["bot_flood", "scraping", "slow_database", "genuine_surge"],
            "evidence": entries,
        })

    def retrieve(self, query: str) -> str:
        if query in self.queries:
            raise ValueError("repeated_evidence_query")
        if query == "traffic_history":
            entry = self._block("traffic", TRAFFIC_METRICS)
            keys = ("requests", "distinct_clients", "app_p95_ms", "error_5xx_rate")
            def series(rows):
                result = []
                for row in rows:
                    metrics = features(row, row["app_requests"])
                    result.append({"start": row["start"], **{key: _numeric(metrics[key]) for key in keys}})
                return result
            entry["recent_minutes"] = series(self.evidence.minutes)
            entry["healthy_minutes"] = series(self.assessment.baseline)
            entries = [entry]
        elif query in ("route_login", "route_catalog"):
            entries = [self._block(query.removeprefix("route_"), ROUTE_METRICS)]
        elif query == "dependency_health":
            entries = [self._block("catalog", DEPENDENCY_METRICS), self._block("traffic", DEPENDENCY_METRICS)]
        elif query == "waf_observations":
            block = self._block("traffic", WAF_METRICS)
            coverage = self.evidence.summary["coverage"]
            metrics = block["metrics"]
            offline = coverage.get("waf", {}).get("available") is False or coverage.get("source") == "offline_fixture"
            for key in WAF_METRICS:
                if offline:
                    metrics["current"][key] = metrics["baseline"][key] = None
            for key in COVERAGE_METRICS:
                metrics["current"]["capture_" + key] = None if offline else _numeric(coverage.get(key))
                metrics["baseline"]["capture_" + key] = None
            metrics["current"].update(capture_observed_requests=_numeric(self.evidence.summary.get("observed_requests")),
                                      capture_persisted_sample_n=_numeric(self.evidence.summary.get("sample_n")),
                                      capture_replay_events=_numeric(coverage.get("replay", {}).get("retained_events")))
            metrics["baseline"].update({key: None for key in metrics["current"] if key.startswith("capture_")})
            entries = [{"id": "waf", "metrics": metrics, "limitations": block["limitations"]}]
        else:
            raise ValueError("invalid_evidence_query")
        return self._publish(entries, {"evidence": entries}, query=query)
