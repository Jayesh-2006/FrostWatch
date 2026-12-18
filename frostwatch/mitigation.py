from dataclasses import dataclass
from typing import Literal

from frostwatch.sandbox import rate_draft_limits
from frostwatch.telemetry import Evidence, replay_history_error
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
            alternatives = [(f"{key}:{limit}", {"requests_per_minute": limit, "aggregation": "source_ip"})
                            for limit in rate_draft_limits(evidence, scope)]
        else:
            alternatives = [(key, {"capability": workload.fallback_capability})] if not replay_history_error(evidence) else []
        for action_key, parameters in alternatives:
            result.append(Proposal(
                f"{incident_id}:{action_key}", kind, target, scope, parameters, 300, True, True,
                supported[hypothesis]["reason"],
                {"rate_login": "Fewer repeated failed login requests reach the application.",
                 "rate_catalog": "Fewer repeated catalog requests reach the application.",
                 "cache_catalog": "Catalog read latency falls while cache age stays within workload limits."}[key],
                supported[hypothesis]["evidence_refs"],
            ))
    return result


def select_candidate(proposals: list[dict], results: list[dict]) -> tuple[str | None, str]:
    supported = {result["action_id"]: result for result in results if result["status"] == "supported"}
    rates = [proposal for proposal in proposals
             if proposal["type"] == "waf_rate_limit" and proposal["action_id"] in supported]
    caches = [proposal for proposal in proposals
              if proposal["type"] == "enable_cached_reads" and proposal["action_id"] in supported]
    if not rates and not caches:
        return None, "Observe: no change candidate passed sandbox validation."
    if caches:
        # Cache relief does not restrict traffic. Its latency/read estimate is not a rate-reduction score.
        selected = min(caches, key=lambda proposal: proposal["action_id"])
        reason = "Fresh cache and dependency relief passed validation."
        if rates:
            reason += " Prefer eligible dependency relief before traffic restriction; rate and cache estimates use different units."
        return selected["action_id"], reason

    def rank(proposal):
        result = supported[proposal["action_id"]]
        estimate, coverage = result["estimate"], result["coverage"]
        return (
            estimate["unknown_affected"],
            estimate["scoped_legitimate_proxy_disruption_fraction"],
            estimate["legitimate_proxy_disrupted"],
            -estimate["suspicious_proxy_reduced"],
            -estimate["suspicious_proxy_reduction_fraction"],
            -estimate["scoped_legitimate_proxy_n"],
            -coverage["scoped_samples_with_key"],
            -proposal["parameters"]["requests_per_minute"],
            proposal["action_id"],
        )

    selected = min(rates, key=rank)
    estimate = supported[selected["action_id"]]["estimate"]
    return selected["action_id"], (
        f"Selected among {len(rates)} supported rate drafts by unknown impact, scoped legitimate disruption, "
        f"suspicious reduction and coverage. Estimated {estimate['suspicious_proxy_reduced']} suspicious requests "
        f"limited, {estimate['legitimate_proxy_disrupted']} legitimate requests disrupted and "
        f"{estimate['unknown_affected']} unknown requests affected."
    )

