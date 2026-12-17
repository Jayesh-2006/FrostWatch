from dataclasses import dataclass
from typing import Literal

from frostwatch.sandbox import rate_draft_limit
from frostwatch.telemetry import Evidence
from frostwatch.workload import Workload


ActionType = Literal["observe", "waf_rate_limit", "enable_cached_reads"]
CATALOGUE = {
    "rate_login": ("waf_rate_limit", "login", "login_failures", "bot_flood"),
    "rate_catalog": ("waf_rate_limit", "catalog", "catalog_concentration", "scraping"),
    "cache_catalog": ("enable_cached_reads", "catalog", "catalog_dependency_latency", "slow_database"),
}


@dataclass(frozen=True)
class Proposal:
    action_id: str
    type: ActionType
    target_ref: str
    route_group: str | None
    parameters: dict[str, int | str]
    ttl_seconds: int
    reversible: bool
    requires_approval: bool
    rationale: str
    expected_signal: str
    evidence_refs: list[str]


def eligible_actions(workload: Workload, signals: list[str]) -> list[str]:
    return [
        key for key, (kind, scope, signal, _) in CATALOGUE.items()
        if signal in signals and scope in workload.routes and scope in workload.allowed_mitigation_scopes
        and (kind != "enable_cached_reads" or workload.fallback_capability)
    ]


def propose(workload: Workload, incident_id: str, finding: dict, evidence: Evidence,
            eligible: list[str]) -> list[Proposal]:
    target = workload.workload_id
    result = [Proposal(
        f"{incident_id}:observe", "observe", target, None, {}, 0, True, False,
        "Keep collecting evidence before changing workload behavior.",
        "Compare traffic and health in the next window.", finding["evidence_refs"],
    )]
    supported = {item["type"]: item for item in finding["hypotheses"] if item["assessment"] == "supported"}
    if finding["primary_type"] in {"unknown", "genuine_surge"} or finding["confidence"] < .65:
        eligible = []
    for key in eligible:
        kind, scope, _, hypothesis = CATALOGUE[key]
        if hypothesis not in supported or scope not in supported[hypothesis]["evidence_refs"]:
            continue
        if finding["primary_type"] not in {hypothesis, "mixed"}:
            continue
        if kind == "waf_rate_limit":
            limit = rate_draft_limit(evidence, scope)
            if limit is None:
                continue
            parameters = {"requests_per_minute": limit, "aggregation": "source_ip"}
        else:
            parameters = {"capability": workload.fallback_capability}
        result.append(Proposal(
            f"{incident_id}:{key}", kind, target, scope, parameters, 300, True, True,
            supported[hypothesis]["reason"],
            {"rate_login": "Fewer repeated failed login requests reach the application.",
             "rate_catalog": "Fewer repeated catalog requests reach the application.",
             "cache_catalog": "Catalog read latency falls while cache age stays within workload limits."}[key],
            supported[hypothesis]["evidence_refs"],
        ))
    return result

