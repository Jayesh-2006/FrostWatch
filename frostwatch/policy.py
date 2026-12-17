"""Deterministic authorization for a single sandboxed draft."""

from dataclasses import dataclass
from datetime import datetime, timedelta
from hashlib import sha256
import json
import re

from frostwatch.sandbox import COLLATERAL_LIMIT, scope_error
from frostwatch.workload import Workload


APPROVAL_WINDOW = timedelta(minutes=3)
EVIDENCE_MAX_AGE = timedelta(minutes=5)
CEDAR = """
permit(principal == Service::"responder", action == Action::"waf_rate_limit", resource)
when { context.sandboxSupported && ["login", "catalog"].contains(context.scope) };

permit(principal == Service::"responder", action == Action::"enable_cached_reads", resource)
when { context.sandboxSupported && context.scope == "catalog" };

forbid(principal, action, resource)
when { context.paused || context.ttl < 60 || context.ttl > 900
       || (context.applying && !context.approved) };
"""


def canonical(value) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def digest(value) -> str:
    return sha256(canonical(value).encode()).hexdigest()


def change_path(workload: Workload, scope: str) -> str:
    path = workload.routes[scope]
    if not re.fullmatch(r"(?:/[A-Za-z0-9_-]+)+", path):
        raise ValueError("unsafe_registered_path")
    for group, other in workload.routes.items():
        if group != scope and (path == other or path.startswith(other + "/") or other.startswith(path + "/")):
            raise ValueError("overlapping_registered_routes")
    return path


@dataclass(frozen=True)
class PolicyDecision:
    decision: str
    allowed: bool
    cedar_policy_version: str
    reasons: list[str]


def evaluate(workload: Workload, incident: dict, proposal: dict, sandbox: dict, now: datetime, *,
             paused: bool, live_binding: str | None, applying: bool = False,
             approved: bool = False) -> PolicyDecision:
    version = digest(CEDAR)

    def deny(reason: str) -> PolicyDecision:
        return PolicyDecision("Forbid", False, version, [reason])

    try:
        if proposal.get("type") == "observe":
            return deny("no_workload_change")
        if error := scope_error(workload, proposal):
            return deny(error)
        if (incident["workload_id"] != workload.workload_id
                or incident["analysis_source"] != "bedrock"
                or incident["primary_type"] in {"unknown", "genuine_surge"}
                or not .65 <= incident["confidence"] <= 1
                or not proposal["action_id"].startswith(incident["incident_id"] + ":")):
            return deny("ineligible_incident")
        change_path(workload, proposal["route_group"])
        if (sandbox.get("action_id") != proposal["action_id"] or sandbox.get("status") != "supported"
                or sandbox.get("kind") != "prediction" or sandbox.get("window") != incident["observation_window"]):
            return deny("sandbox_not_supported")
        start, end = (datetime.fromisoformat(sandbox["window"][key]) for key in ("start", "end"))
        if end - start != timedelta(minutes=1) or not timedelta(0) <= now - end <= EVIDENCE_MAX_AGE:
            return deny("stale_or_invalid_observation")
        coverage = incident["coverage"]
        if live_binding is not None and (coverage.get("source") != "owned_cloudwatch"
                                         or coverage.get("acl_binding") != digest(live_binding)):
            return deny("untrusted_live_evidence")
        if proposal["type"] == "waf_rate_limit":
            estimate = sandbox["estimate"]
            if (sandbox["method"] != "rolling_rate_replay"
                    or sandbox["coverage"]["rate_key_source"] != "waf_observed_ip"
                    or not 0 <= estimate["scoped_legitimate_proxy_disruption_fraction"] < COLLATERAL_LIMIT
                    or estimate["scoped_legitimate_proxy_n"] < 5 or estimate["legitimate_proxy_n"] < 10
                    or estimate["unknown_affected"] != 0 or estimate["suspicious_proxy_reduced"] <= 0):
                return deny("unsafe_or_uncertain_rate_impact")
        else:
            probe = sandbox["cache_observation"]
            elapsed = (now - datetime.fromisoformat(probe["checked_at"])).total_seconds()
            if (sandbox["method"] != "cache_eligibility" or probe["source"] != "owned_workload"
                    or probe["served_cached_read"] is not True or probe["fresh_for_candidate_ttl"] is not True
                    or not 0 <= elapsed <= 300 or not 0 <= probe["snapshot_age_seconds"]
                    or probe["snapshot_age_seconds"] + elapsed + proposal["ttl_seconds"] > probe["max_age_seconds"]):
                return deny("cache_not_fresh_for_ttl")
        if paused or (applying and not approved):
            return deny("paused" if paused else "approval_required")
        from cedarpy import is_authorized

        result = is_authorized({
            "principal": 'Service::"responder"',
            "action": f'Action::{json.dumps(proposal["type"])}',
            "resource": f'Workload::{json.dumps(workload.workload_id)}',
            "context": {"sandboxSupported": True, "scope": proposal["route_group"],
                        "ttl": proposal["ttl_seconds"], "paused": paused,
                        "applying": applying, "approved": approved},
        }, CEDAR, [])
        if result.diagnostics.errors:
            return deny("policy_evaluation_error")
        if not result.allowed:
            return deny("cedar_denied")
        return PolicyDecision("ApplyApproved" if applying else "RequestApproval", True, version, [])
    except Exception:
        return deny("policy_evaluation_error")
