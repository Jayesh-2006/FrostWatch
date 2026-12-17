import json
from collections.abc import Callable

from frostwatch.watcher import EvidenceBlock

TYPES = {"bot_flood", "scraping", "slow_database", "genuine_surge"}
Reasoner = Callable[[list[EvidenceBlock], dict], str]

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


def parse_finding(raw: str, blocks: list[EvidenceBlock]) -> dict:
    if len(raw) > 12_000:
        raise ValueError("finding_too_large")
    result = json.loads(raw, object_pairs_hook=_unique_fields)
    _object(result, "confidence severity summary evidence_refs hypotheses")
    confidence = result["confidence"]
    if type(confidence) not in (int, float) or not 0 <= confidence <= 1:
        raise ValueError("invalid_confidence")
    if result["severity"] not in ("low", "medium", "high"):
        raise ValueError("invalid_severity")
    ids = {block["id"] for block in blocks}
    metrics = {block["id"]: block["metrics"] for block in blocks}
    _text(result["summary"], 600)
    _refs(result["evidence_refs"], ids)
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
            scope = {"bot_flood": "login", "scraping": "catalog", "slow_database": "catalog",
                     "genuine_surge": "traffic"}[name]
            current, baseline = metrics[scope]["current"], metrics[scope]["baseline"]
            if scope not in item["evidence_refs"]:
                raise ValueError("missing_supported_hypothesis_evidence")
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
            supported.add(name)
    return {"primary_type": "mixed" if len(supported) > 1 else next(iter(supported), "unknown"), **result}


def fallback(hypotheses: list[str], signals: list[str]) -> dict:
    kind = "mixed" if len(hypotheses) > 1 else (hypotheses or ["unknown"])[0]
    refs = {"bot_flood": "login", "scraping": "catalog", "slow_database": "catalog",
            "genuine_surge": "traffic"}
    return {
        "primary_type": kind, "confidence": .5 if hypotheses else 0, "severity": "low",
        "summary": "Threshold signals: " + ", ".join(signals) + ". Rule-based assessment only.",
        "evidence_refs": sorted({"traffic", *(refs[value] for value in hypotheses)}),
        "hypotheses": [
            {"type": value, "assessment": "possible", "reason": "Matched Watcher thresholds.",
             "evidence_refs": [refs[value]]} for value in hypotheses
        ],
    }

