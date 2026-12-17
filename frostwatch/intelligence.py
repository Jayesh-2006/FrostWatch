from dataclasses import asdict
from collections.abc import Callable
from datetime import datetime, timedelta
import json
import sqlite3
from uuid import NAMESPACE_URL, uuid5

from frostwatch.analyst import Reasoner, fallback, parse_finding
from frostwatch.mitigation import eligible_actions, propose
from frostwatch.sandbox import CacheProbe, validate_proposals
from frostwatch.telemetry import Evidence, Window
from frostwatch.watcher import BASELINE_MINUTES, baseline_ready, detect, evidence_blocks
from frostwatch.workload import Workload

COOLDOWN_MINUTES = 5


def investigate(workload: Workload, evidence: Evidence, window: Window,
                store: sqlite3.Connection, reasoner: Reasoner | None = None,
                cache_probe: Callable[[], CacheProbe] | None = None) -> dict:
    expected = [((window.start + timedelta(minutes=index)).isoformat(),
                 (window.start + timedelta(minutes=index + 1)).isoformat())
                for index in range(BASELINE_MINUTES + 1)]
    if (window.end - window.start != timedelta(minutes=BASELINE_MINUTES + 1)
            or [(row["start"], row["end"]) for row in evidence.minutes] != expected
            or not baseline_ready(evidence)):
        return {"decision": "insufficient_evidence"}

    blocks = evidence_blocks(evidence.minutes)
    signals, hypotheses = detect(blocks)
    start, end = expected[-1]
    scope = (workload.workload_id, end)
    with store:
        # Serialize check and insert across local invocations using this database.
        store.execute("BEGIN IMMEDIATE")
        store.execute("""CREATE TABLE IF NOT EXISTS incidents (
            workload TEXT, window_end TEXT, payload TEXT, PRIMARY KEY (workload, window_end)
        )""")
        existing = store.execute("SELECT payload FROM incidents WHERE workload = ? AND window_end = ?", scope).fetchone()
        if existing:
            return {"decision": "duplicate", "incident": json.loads(existing[0])}
        if not signals:
            return {"decision": "normal"}
        latest = store.execute("SELECT MAX(window_end) FROM incidents WHERE workload = ?", scope[:1]).fetchone()[0]
        if latest and datetime.fromisoformat(end) < datetime.fromisoformat(latest) + timedelta(minutes=COOLDOWN_MINUTES):
            return {"decision": "cooldown"}

        incident_id = str(uuid5(NAMESPACE_URL, f"frostwatch/{workload.workload_id}/{end}"))
        eligible = eligible_actions(workload, signals)
        usage: dict = {"model_calls": 0}
        finding = fallback(hypotheses, signals)
        source, error = "rules", None
        if reasoner:
            try:
                finding, source = parse_finding(reasoner(blocks, usage), blocks), "bedrock"
            except (ValueError, TimeoutError) as exc:
                error = str(exc) if type(exc) is ValueError else type(exc).__name__

        candidates = propose(workload, incident_id, finding, evidence, eligible)
        proposals = [asdict(item) for item in candidates]
        incident = {
            "schema_version": 1, "incident_id": incident_id, "workload_id": workload.workload_id,
            "opened_at": datetime.now(window.end.tzinfo).isoformat(),
            "observation_window": {"start": start, "end": end},
            "baseline_window": {"start": window.start.isoformat(), "end": start},
            "state": "PLANNED" if len(candidates) > 1 else "OBSERVED",
            "watcher_signals": signals, "initial_hypotheses": hypotheses,
            "analysis_source": source, "analysis_error": error, "model_usage": usage,
            **finding, "evidence": blocks, "coverage": evidence.summary["coverage"],
            "proposed_actions": proposals,
            "sandbox_results": validate_proposals(workload, evidence, proposals, cache_probe),
        }
        store.execute("INSERT INTO incidents VALUES (?, ?, ?)", (*scope, json.dumps(incident, allow_nan=False)))
        return {"decision": "anomaly", "incident": incident}

