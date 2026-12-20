import json
from collections.abc import Callable
from math import isfinite
from typing import Protocol, runtime_checkable

from frostwatch.watcher import EvidenceBlock
from frostwatch.investigation import COMPARISONS, InvestigationEvidence

TYPES = {"bot_flood", "scraping", "slow_database", "genuine_surge"}
Reasoner = Callable[[list[EvidenceBlock], dict], str]


@runtime_checkable
class AdaptiveReasoner(Protocol):
    def investigate(self, context: InvestigationEvidence, usage: dict) -> str: ...

SYSTEM_PROMPT = """Investigate an application incident with read_evidence, then submit_finding.
Call read_evidence once, then call submit_finding once. Put every hypothesis in that one submission.
Each evidence value is current one-minute observation versus the median baseline minute.
Use supported only when the measurements favor that explanation. Use possible when signals compete
or coverage is thin, and contradicted when the observed direction goes against it. Multiple separate
mechanisms can be supported. Compare actual numbers in your summary and mention material conflicts.
Do not make up metrics or infer authenticated identity from observed pseudonyms.

Evidence questions:
- bot_flood: did failed login volume rise materially, with repeated activity? Cite login.
- scraping: did repeated catalog browsing rise or become concentrated while dependency health stayed
  stable? Cite catalog. If login failures and repeated catalog browsing both have evidence, assess
  each independently. Shared pseudonyms alone are weak evidence.
- slow_database: did catalog dependency p95 rise with adequate samples? Compare dependency p95
  directly. This label denotes an observed slow dependency, regardless of underlying service.
- genuine_surge: did overall demand and client breadth rise while activity remained broadly spread
  and service health mostly held? Cite traffic. Volume alone is insufficient.
The planner is separate. Only submit a succinct summary, severity, confidence, citations and hypotheses."""


def _object(value, fields):
    if not isinstance(value, dict) or set(value) != set(fields.split()):
        raise ValueError("invalid_finding_shape")


def _text(value, limit):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError("invalid_finding_text")


def _refs(value, ids):
    if (not isinstance(value, list) or not 1 <= len(value) <= len(ids)
            or any(not isinstance(ref, str) or ref not in ids for ref in value)
            or len(set(value)) != len(value)):
        raise ValueError("invalid_evidence_reference")


def _unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate_json_field")
    return result


SCOPES = {"bot_flood": "login", "scraping": "catalog", "slow_database": "catalog",
          "genuine_surge": "traffic"}


def _prerequisite(name, current, baseline):
    if name == "bot_flood" and current["login_failures"] <= baseline["login_failures"]:
        raise ValueError("unsupported_login_flood")
    if name == "slow_database" and (
        current["dependency_latency_n"] < 5 or baseline["dependency_latency_n"] < 5
        or current["dependency_p95_ms"] is None or baseline["dependency_p95_ms"] is None
        or current["dependency_p95_ms"] <= baseline["dependency_p95_ms"] + 100
    ):
        raise ValueError("unsupported_dependency_slowdown")
    if name == "scraping" and (
        current["requests"] <= baseline["requests"]
        or ((current["top_client_share"] or 0) <= (baseline["top_client_share"] or 0)
            and (current["rapid_repeat_requests"] or 0) <= (baseline["rapid_repeat_requests"] or 0))
    ):
        raise ValueError("unsupported_catalog_repetition")
    if name == "genuine_surge" and (
        current["requests"] <= baseline["requests"] or current["distinct_clients"] <= baseline["distinct_clients"]
    ):
        raise ValueError("unsupported_demand_surge")


def fixed_support_constraints(blocks: list[EvidenceBlock]) -> dict[str, str]:
    """Expose the same numerical prerequisites that validate fixed submissions."""
    metrics = {block["id"]: block["metrics"] for block in blocks}
    result = {}
    for name, scope in SCOPES.items():
        block = metrics[scope]
        try:
            _prerequisite(name, block["current"], block["baseline"])
        except ValueError as exc:
            result[name] = str(exc)
        else:
            result[name] = "prerequisite_met"
    return result


def _submission(raw, fields):
    if not isinstance(raw, str):
        raise ValueError("invalid_finding_size")
    if len(raw) > 12_000:
        raise ValueError("finding_too_large")
    try:
        result = json.loads(raw, object_pairs_hook=_unique_fields)
    except RecursionError as exc:
        raise ValueError("invalid_finding_shape") from exc
    _object(result, fields)
    confidence = result["confidence"]
    if type(confidence) not in (int, float) or not 0 <= confidence <= 1:
        raise ValueError("invalid_confidence")
    return result


def _header(raw, ids):
    result = _submission(raw, "confidence severity summary evidence_refs hypotheses")
    if result["severity"] not in ("low", "medium", "high"):
        raise ValueError("invalid_severity")
    _text(result["summary"], 600)
    _refs(result["evidence_refs"], ids)
    return result


def parse_finding(raw: str, blocks: list[EvidenceBlock]) -> dict:
    ids = {block["id"] for block in blocks}
    metrics = {block["id"]: block["metrics"] for block in blocks}
    result = _header(raw, ids)
    hypotheses = result["hypotheses"]
    if not isinstance(hypotheses, list) or not 1 <= len(hypotheses) <= 4:
        raise ValueError("invalid_hypotheses")
    seen, supported = set(), set()
    for item in hypotheses:
        _object(item, "type assessment reason evidence_refs")
        name = item["type"]
        if not isinstance(name, str) or name not in TYPES or name in seen:
            raise ValueError("invalid_hypothesis_type")
        seen.add(name)
        if item["assessment"] not in ("supported", "possible", "contradicted"):
            raise ValueError("invalid_assessment")
        _text(item["reason"], 400)
        _refs(item["evidence_refs"], ids)
        if item["assessment"] == "supported":
            scope = SCOPES[name]
            current, baseline = metrics[scope]["current"], metrics[scope]["baseline"]
            if scope not in item["evidence_refs"]:
                raise ValueError("missing_supported_hypothesis_evidence")
            _prerequisite(name, current, baseline)
            supported.add(name)
    return {"primary_type": "mixed" if len(supported) > 1 else next(iter(supported), "unknown"), **result}


CITATIONS = {"bot_flood": "L1", "scraping": "C1", "slow_database": "D1", "genuine_surge": "T1"}


def _comparison(ref, available):
    scope, keys = COMPARISONS[ref]
    block = available.get(scope, {})
    if block.get("id") != scope or block.get("comparisons", {}).get(ref) != list(keys):
        raise ValueError("unretrieved_comparison")
    current, baseline = (block["metrics"][side] for side in ("current", "baseline"))
    measurements = []
    for key in keys:
        if all(type(row.get(key)) in (int, float) and isfinite(row[key]) for row in (current, baseline)):
            measurements.append({"evidence_ref": scope, "metric": key,
                                 "current": current[key], "baseline": baseline[key]})
        elif ref != "C1" or key == "requests":
            raise ValueError("missing_required_measurements")
    if ref == "C1" and len(measurements) < 2:
        raise ValueError("missing_repetition_measurement")
    return measurements


def _check_direction(name, measurements, assessment, limitations):
    current, baseline = ({m["metric"]: m[side] for m in measurements} for side in ("current", "baseline"))
    if "app_collection_incomplete" in limitations:
        raise ValueError("insufficient_supported_evidence")
    if name == "slow_database" and min(current["dependency_latency_n"], baseline["dependency_latency_n"]) < 5:
        raise ValueError("insufficient_dependency_samples")
    if name == "scraping" and "low_client_coverage" in limitations:
        raise ValueError("insufficient_client_coverage")
    if name == "genuine_surge" and min(current["client_coverage"], baseline["client_coverage"]) < .8:
        raise ValueError("insufficient_client_coverage")
    if assessment == "contradicted":
        # Missing observations or a small increase are not contrary measurements.
        if name == "bot_flood":
            opposed = current["login_failures"] <= baseline["login_failures"]
        elif name == "slow_database":
            opposed = current["dependency_p95_ms"] <= baseline["dependency_p95_ms"]
        elif name == "scraping":
            opposed = current["requests"] <= baseline["requests"] or (
                len(measurements) == 3 and all(current[k] <= baseline[k] for k in ("top_client_share", "rapid_repeat_requests"))
            )
        else:
            opposed = current["requests"] <= baseline["requests"] or current["distinct_clients"] <= baseline["distinct_clients"]
        if not opposed:
            raise ValueError("unsupported_contradiction")
        return
    if name == "scraping":
        # Never interpret an absent baseline as zero.
        for key in ("top_client_share", "rapid_repeat_requests"):
            current.setdefault(key, None)
            baseline.setdefault(key, None)
    _prerequisite(name, current, baseline)
    if name == "genuine_surge" and assessment == "supported" and (
        current["distinct_clients"] < 2 * max(1, baseline["distinct_clients"]) or current["top_client_share"] > .25
    ):
        raise ValueError("unsupported_demand_surge")


def _adaptive_hypothesis(item, available):
    item = {"support": [], "conflict": [], **item}
    _object(item, "type assessment reason support conflict")
    name, assessment = item["type"], item["assessment"]
    if assessment not in ("supported", "possible", "contradicted"):
        raise ValueError("invalid_assessment")
    _text(item["reason"], 400)
    refs, conflicts = item["support"], item["conflict"]
    for value in (refs, conflicts):
        if value != []:
            _refs(value, COMPARISONS)
    if set(refs).intersection(conflicts):
        raise ValueError("conflicting_evidence_reference")
    expected = CITATIONS[name]
    if assessment == "contradicted":
        if refs or conflicts != [expected]:
            raise ValueError("missing_conflicting_measurements")
    elif refs != [expected]:
        raise ValueError("missing_supported_hypothesis_evidence")
    elif conflicts and (assessment != "possible" or name != "genuine_surge" or not set(conflicts) <= {"L1", "C1"}):
        raise ValueError("unsupported_conflict")

    measurements = _comparison(expected, available)
    scope = SCOPES[name]
    limitations = set(available[scope]["limitations"])
    _check_direction(name, measurements, assessment, limitations)
    # An alternative source of traffic can qualify a tentative demand explanation.
    if assessment == "possible":
        for ref in conflicts:
            other = "bot_flood" if ref == "L1" else "scraping"
            contrary = _comparison(ref, available)
            flags = available[SCOPES[other]]["limitations"]
            _check_direction(other, contrary, "supported", flags)
            measurements.extend(contrary)
            limitations.update(flags)
    return {"type": name, "assessment": assessment, "reason": item["reason"],
            "evidence_refs": [COMPARISONS[ref][0] for ref in refs],
            "conflicting_evidence_refs": [COMPARISONS[ref][0] for ref in conflicts],
            "measurements": measurements, "limitations": sorted(limitations)}


def parse_adaptive_finding(raw: str, available: dict[str, dict]) -> dict:
    result = _submission(raw, "confidence uncertainty hypotheses abstain")
    _text(result["uncertainty"], 400)
    abstain = result["abstain"]
    if type(abstain) is not bool:
        raise ValueError("invalid_abstention")
    hypotheses = result["hypotheses"]
    if (not isinstance(hypotheses, list) or len(hypotheses) > 4 or not hypotheses and not abstain):
        raise ValueError("invalid_hypotheses")
    seen, accepted, invalid = set(), [], []
    for item in hypotheses:
        if not isinstance(item, dict):
            raise ValueError("invalid_hypothesis_shape")
        name = item.get("type")
        if not isinstance(name, str) or name not in TYPES or name in seen:
            raise ValueError("invalid_hypothesis_type")
        seen.add(name)
        try:
            accepted.append(_adaptive_hypothesis(item, available))
        except (ValueError, KeyError, TypeError, OverflowError) as exc:
            invalid.append({"type": name, "reason": str(exc) if isinstance(exc, ValueError)
                            else "invalid_hypothesis_measurements"})
    if not accepted and not abstain:
        raise ValueError("no_valid_hypotheses")
    if abstain:
        for item in accepted:
            if item["assessment"] == "supported":
                item["assessment"] = "possible"
    supported = sorted(item["type"] for item in accepted if item["assessment"] == "supported")
    primary = "mixed" if len(supported) > 1 else next(iter(supported), "unknown")
    refs = sorted({ref for item in accepted for ref in item["evidence_refs"] + item["conflicting_evidence_refs"]})
    summary = "Analyst abstained." if abstain else "No supported diagnosis."
    if supported:
        summary = "Supported: " + ", ".join(supported) + "."
    if invalid:
        summary += " Invalid hypotheses withheld."
    return {"primary_type": primary, "confidence": result["confidence"], "abstain": abstain,
            "severity": "high" if primary == "mixed" else "medium" if supported else "low",
            "summary": summary + " Uncertainty: " + result["uncertainty"],
            "evidence_refs": refs, "hypotheses": accepted,
            "evidence_sufficiency": ("partial" if invalid else "sufficient") if supported else "insufficient",
            "hypothesis_validation": invalid}


def fallback(hypotheses: list[str], signals: list[str]) -> dict:
    kind = "mixed" if len(hypotheses) > 1 else (hypotheses or ["unknown"])[0]
    refs = {"bot_flood": "login", "scraping": "catalog", "slow_database": "catalog",
            "genuine_surge": "traffic"}
    return {
        "primary_type": kind, "confidence": .5 if hypotheses else 0, "severity": "low",
        "evidence_sufficiency": "insufficient",
        "summary": "Threshold signals: " + ", ".join(signals) + ". Rule-based assessment only.",
        "evidence_refs": sorted({"traffic", *(refs[value] for value in hypotheses)}),
        "hypotheses": [
            {"type": value, "assessment": "possible", "reason": "Matched Watcher thresholds.",
             "evidence_refs": [refs[value]]} for value in hypotheses
        ],
    }

