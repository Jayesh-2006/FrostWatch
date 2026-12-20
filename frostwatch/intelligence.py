from dataclasses import asdict
from collections.abc import Callable
from datetime import datetime
import json
import sqlite3

from frostwatch.analyst import AdaptiveReasoner, Reasoner, fallback, parse_adaptive_finding, parse_finding
from frostwatch.investigation import InvestigationEvidence
from frostwatch.mitigation import eligible_actions, propose, select_candidate
from frostwatch.sandbox import CacheProbe, validate_proposals
from frostwatch.telemetry import Evidence, Window
from frostwatch.watcher import Assessment, assess_window, incident_id_for, latest_observation
from frostwatch.workload import Workload


def build_incident(workload: Workload, evidence: Evidence, window: Window, assessment: Assessment,
                   reasoner: Reasoner | AdaptiveReasoner | None = None,
                   cache_probe: Callable[[], CacheProbe] | None = None) -> dict:
    blocks, signals, hypotheses = assessment.blocks, assessment.signals, assessment.hypotheses
    start, end = evidence.minutes[-1]["start"], evidence.minutes[-1]["end"]
    incident_id = incident_id_for(workload.workload_id, end)
    eligible = eligible_actions(workload, signals)
    usage: dict = {"model_calls": 0, "strategy": "rules"}
    finding = fallback(hypotheses, signals)
    source, error = "rules", None
    context = None
    if reasoner:
        try:
            if isinstance(reasoner, AdaptiveReasoner):
                context = InvestigationEvidence(evidence, assessment)
                raw = reasoner.investigate(context, usage)
                finding = parse_adaptive_finding(raw, context.available)
            else:
                usage["strategy"] = "fixed"
                finding = parse_finding(reasoner(blocks, usage), blocks)
            source = "bedrock"
        except (ValueError, TimeoutError) as exc:
            error = str(exc) if type(exc) is ValueError else type(exc).__name__

    candidates = propose(workload, incident_id, finding, evidence, eligible)
    proposals = [asdict(item) for item in candidates]
    results = validate_proposals(workload, evidence, proposals, cache_probe, blocks=blocks)
    selected, rationale = select_candidate(proposals, results)
    baseline = [{"start": row["start"], "end": row["end"]} for row in assessment.baseline]
    display_blocks = list(blocks)
    if context is not None and "waf" in context.available:
        waf = context.available["waf"]["metrics"]
        display_blocks.append({"id": "waf", "metrics": {
            side: {**dict.fromkeys(blocks[0]["metrics"][side]), **waf[side]} for side in ("current", "baseline")
        }})
    return {
        "schema_version": 1, "incident_id": incident_id, "workload_id": workload.workload_id,
        "opened_at": datetime.now(window.end.tzinfo).isoformat(),
        "observation_window": {"start": start, "end": end},
        "baseline_window": {"start": baseline[0]["start"], "end": baseline[-1]["end"]},
        "baseline_minutes": baseline,
        "state": "PLANNED" if selected else "OBSERVED",
        "latest_observation": latest_observation(assessment, window, settled=True),
        "watcher_signals": signals, "initial_hypotheses": hypotheses,
        "anomaly_streak": assessment.state["anomaly_streak"],
        "signal_streaks": assessment.state["signal_streaks"],
        "analysis_source": source, "analysis_error": error, "model_usage": usage,
        **finding, "evidence": display_blocks, "coverage": evidence.summary["coverage"],
        **({"investigation_evidence": list(context.available.values()), "investigation_queries": context.queries}
           if context is not None else {}),
        "proposed_actions": proposals, "sandbox_results": results,
        "selected_action": selected, "selection_rationale": rationale,
    }


def investigate(workload: Workload, evidence: Evidence, window: Window,
                store: sqlite3.Connection, reasoner: Reasoner | AdaptiveReasoner | None = None,
                cache_probe: Callable[[], CacheProbe] | None = None) -> dict:
    scope = (workload.workload_id, window.end.isoformat())
    with store:
        store.execute("BEGIN IMMEDIATE")
        store.execute("""CREATE TABLE IF NOT EXISTS incidents (
            workload TEXT, window_end TEXT, payload TEXT, PRIMARY KEY (workload, window_end)
        )""")
        store.execute("""CREATE TABLE IF NOT EXISTS watcher_state (
            workload TEXT PRIMARY KEY, payload TEXT
        )""")
        existing = store.execute("SELECT payload FROM incidents WHERE workload = ? AND window_end = ?", scope).fetchone()
        if existing:
            return {"decision": "duplicate", "incident": json.loads(existing[0])}
        saved = store.execute("SELECT payload FROM watcher_state WHERE workload = ?", scope[:1]).fetchone()
        assessment = assess_window(workload, evidence, window, json.loads(saved[0]) if saved else {})
        if assessment.decision in {"duplicate", "stale"}:
            return {"decision": assessment.decision}
        store.execute("INSERT OR REPLACE INTO watcher_state VALUES (?, ?)",
                      (workload.workload_id, json.dumps(assessment.state, allow_nan=False)))
        if assessment.decision == "EXISTING_INCIDENT_UPDATED":
            row = store.execute("SELECT payload FROM incidents WHERE workload = ? AND window_end = ?",
                                (scope[0], assessment.episode_end)).fetchone()
            if row:
                incident = json.loads(row[0])
                incident["latest_observation"] = latest_observation(assessment, window, settled=True)
                store.execute("UPDATE incidents SET payload = ? WHERE workload = ? AND window_end = ?",
                              (json.dumps(incident, allow_nan=False), scope[0], assessment.episode_end))
                return {"decision": assessment.decision, "incident": incident}
        if assessment.decision != "NEW_ANOMALY":
            return {"decision": assessment.decision}
        incident = build_incident(workload, evidence, window, assessment, reasoner, cache_probe)
        store.execute("INSERT INTO incidents VALUES (?, ?, ?)", (*scope, json.dumps(incident, allow_nan=False)))
        return {"decision": "NEW_ANOMALY", "incident": incident}
