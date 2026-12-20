"""Focused offline regressions for replay, selection, and Watcher state.

All CloudWatch records and SDK clients in this script are local fixtures.
"""
from copy import deepcopy
from dataclasses import replace
from datetime import datetime, timedelta, timezone
import json
import sqlite3
from unittest.mock import Mock, patch

from frostwatch.aws_telemetry import CloudWatchEvidence, persist
from frostwatch.intelligence import build_incident, investigate
from frostwatch.mitigation import select_candidate
from frostwatch.policy import evaluate
from frostwatch.rate_scope import rate_scope
from frostwatch.sandbox import rate_draft_limits, validate_proposals
from frostwatch.telemetry import Window, aggregate, normalize_app, normalize_waf, rate_history_error
from frostwatch.watcher import assess_window
from frostwatch.workload import Workload
from infrastructure.mitigation_targets import RegionalRateLimit
from infrastructure import operator_runtime
from infrastructure.sandbox_cache import probe_isolated_storefront
from infrastructure.settings import STAGE
from scripts.investigate import fixture_window
from simulator.refinement import journey_fixture

MINUTE = timedelta(minutes=1)
ACL = "arn:aws:wafv2:ap-southeast-2:123456789012:regional/webacl/test/test-id"


class Logs:
    def __init__(self, app, waf):
        self.groups = {"app": app, "waf": waf}

    def filter_log_events(self, logGroupName, startTime, endTime, limit, nextToken="0", filterPattern=None):
        rows = self.groups[logGroupName]
        offset = int(nextToken)
        events = [{"message": json.dumps(row), "ingestionTime": endTime} for row in rows[offset:offset + limit]]
        return {"events": events, **({"nextToken": str(offset + limit)} if offset + limit < len(rows) else {})}


def joined_fixture(workload, window, *, extra=False):
    app, waf, ips = [], [], {}
    for index in range(workload.window_minutes + 1):
        baseline = index < workload.window_minutes
        minute = window.start + index * MINUTE
        for row in journey_fixture("flood", workload, minute, 81391 + index, baseline):
            row["gateway_request_id"] = row["request_id"]
            app.append(row)
    if extra:
        attack = next(row for row in app if row["login_success"] is False
                      and datetime.fromisoformat(row["timestamp"]) >= window.end - MINUTE
                      and row["status"] == 401)
        # An excluded method or descendant must not add traffic to an exact POST login rule.
        for index in range(24):
            request_id = f"excluded-request-{index:03}"
            app.append({**attack, "request_id": request_id, "gateway_request_id": request_id,
                        "timestamp": (window.end - MINUTE + timedelta(seconds=index / 10)).isoformat(),
                        "method": "GET" if index % 2 else "POST", "login_success": None})
    for row in app:
        client = row["client_id"]
        if client not in ips:
            ips[client] = f"192.0.2.{len(ips) + 1}"
        path = workload.routes[row["route_group"]]
        if row["request_id"].startswith("excluded-request") and row["method"] == "POST":
            path += "/child"
        waf.append({
            "webaclId": ACL, "httpSourceName": "APIGW",
            "httpSourceId": f"123456789012:stubapi:{STAGE}", "action": "ALLOW",
            "timestamp": int(datetime.fromisoformat(row["timestamp"]).timestamp() * 1000),
            "httpRequest": {"requestId": row["request_id"], "uri": f"/{STAGE}{path}",
                            "clientIp": ips[client], "httpMethod": row["method"]},
        })
    return app, waf


def collector(app, waf):
    return CloudWatchEvidence(Logs(app, waf), "app", "waf", ACL, STAGE, "stubapi")


def mock_finding(blocks, usage):
    return json.dumps({"confidence": .9, "severity": "high", "summary": "Fixture login flood.",
                       "evidence_refs": ["login"], "hypotheses": [
                           {"type": "bot_flood", "assessment": "supported", "reason": "Failures increased.",
                            "evidence_refs": ["login"]}]})


def check_replay(workload, end):
    window = Window(end - (workload.window_minutes + 1) * MINUTE, end)
    app, waf = joined_fixture(workload, window)
    evidence = collector(app, waf).query(window, workload, replay_keys=True)
    assert evidence.summary["coverage"]["replay"]["rate_complete"]
    assert evidence.minutes[-1]["observed_requests"] > 20
    assert all(len(rows) <= 20 for rows in evidence.samples.values())
    assert len(evidence.replay) == evidence.summary["observed_requests"]

    ddb = Mock()
    assert persist(ddb, "fixture", workload, evidence) == 2 * len(evidence.minutes)
    items = ddb.transact_write_items.call_args.kwargs["TransactItems"]
    samples = [item["Put"]["Item"]["events"]["L"] for item in items if "events" in item["Put"]["Item"]]
    assert max(map(len, samples)) == 20
    assert all(not {"edge_rate_key", "edge_time", "rate_scope"} & event["M"].keys()
               for sample in samples for event in sample)
    for put in items:
        item = put["Put"]["Item"]
        kind, stamp = item["record_key"]["S"].split("#", 1)
        minute_end = datetime.fromisoformat(stamp) + MINUTE
        ttl = workload.sample_ttl_seconds if kind == "sample" else workload.aggregate_ttl_seconds
        assert int(item["expires_at"]["N"]) == int(minute_end.timestamp()) + ttl

    assessment = assess_window(workload, evidence, window, {})
    assert assessment.decision == "anomaly"
    incident = build_incident(workload, evidence, window, assessment, mock_finding)
    proposals, results = incident["proposed_actions"], incident["sandbox_results"]
    rates = [draft for draft in proposals if draft["type"] == "waf_rate_limit"]
    assert len(rates) == 3
    selected = incident["selected_action"]
    assert selected and selected == select_candidate(proposals[::-1], results[::-1])[0]
    best = next(result for result in results if result["action_id"] == selected)
    assert best["status"] == "supported"
    assert best["estimate"]["suspicious_proxy_reduced"] == max(
        result["estimate"]["suspicious_proxy_reduced"] for result in results if result["status"] == "supported")
    print(f"Complete joined replay: {len(evidence.replay)} events, "
          f"{evidence.minutes[-1]['observed_requests']} current, 20 persisted; "
          f"rates {[draft['parameters']['requests_per_minute'] for draft in rates]}, "
          f"selected {best['estimate']['suspicious_proxy_reduced']} suspicious reductions.")
    cache = {"action_id": "cache-fixture", "type": "enable_cached_reads"}
    assert select_candidate([*rates, cache], [*results, {"action_id": cache["action_id"], "status": "supported"}])[0] == cache["action_id"]

    extra = collector(*joined_fixture(workload, window, extra=True)).query(window, workload, replay_keys=True)
    assert rate_draft_limits(extra, "login") == rate_draft_limits(evidence, "login")
    compared = validate_proposals(workload, extra, rates)
    assert [row["estimate"]["suspicious_proxy_reduced"] for row in compared] == [
        row["estimate"]["suspicious_proxy_reduced"] for row in results if row["kind"] == "prediction" and row["estimate"]]
    assert all(row["coverage"]["scoped_samples"] == original["coverage"]["scoped_samples"]
               for row, original in zip(compared, results[1:]))

    broken = [
        replace(evidence, replay=None),
        replace(evidence, replay=evidence.replay[:-1]),
        collector(app, waf[:-1]).query(window, workload, replay_keys=True),
        collector(app * (2001 // len(app) + 1), waf).query(window, workload, replay_keys=True),
    ]
    for incomplete in broken:
        assert rate_history_error(incomplete)
        assert all(row["status"] == "insufficient_evidence" for row in validate_proposals(workload, incomplete, rates))
        assert rate_draft_limits(incomplete, "login") == []
    assert broken[-1].summary["coverage"]["app"]["truncated"]

    fallback = build_incident(workload, evidence, window, assessment)
    assert fallback["selected_action"] is None and fallback["state"] == "OBSERVED"
    chosen = next(row for row in proposals if row["action_id"] == selected)
    now = end + MINUTE
    assert evaluate(workload, incident, chosen, best, now, paused=False, live_binding=ACL).allowed
    assert not evaluate(workload, {**incident, "analysis_source": "rules"}, chosen, best, now,
                        paused=False, live_binding=ACL).allowed
    assert not evaluate(workload, incident, chosen, best, now, paused=False,
                        live_binding=ACL, applying=True, approved=False).allowed
    synthetic = aggregate(window, workload,
                          [normalize_app(row, workload, fixture_path=workload.routes[row["route_group"]]) for row in app],
                          [], {"source": "offline_fixture", "app": {"truncated": False}}, retain_replay=True)
    withheld = build_incident(workload, synthetic, window, assess_window(workload, synthetic, window, {}), mock_finding)
    assert len(withheld["proposed_actions"]) > 1
    assert not withheld["selected_action"] and withheld["state"] == "OBSERVED"
    assert not any(row["status"] == "supported" for row in withheld["sandbox_results"])
    shared = collector(app, [{**row, "httpRequest": {**row["httpRequest"], "clientIp": "192.0.2.1"}}
                             for row in waf]).query(window, workload, replay_keys=True)
    assert validate_proposals(workload, shared, rates)[0]["reason"] == "estimated_legitimate_disruption"
    print("Excluded methods and descendants, missing/unjoined/truncated history, fallback, and Cedar gates passed.")

    # Exercise the scheduled entry point with a local journal, collector and
    # response stub. Supply a finding without creating a Bedrock client.
    runtime = operator_runtime.Runtime.__new__(operator_runtime.Runtime)
    runtime.workload = workload
    runtime.journal = Mock()
    runtime.journal.read.return_value = {}
    runtime.journal.active_incidents.return_value = []
    runtime.evidence = Mock(wraps=collector(app, waf))
    runtime.evidence.measure = Mock(return_value=object())
    runtime.model_available = Mock(return_value=False)
    waf_target = Mock(binding="fixture-binding")
    waf_target._read.return_value = ({"Rules": []}, "fixture-lock-token")
    runtime.targets = {"waf_rate_limit": waf_target}
    runtime.response = Mock()
    runtime.response.prepare.return_value = {"state": "PENDING_APPROVAL"}

    def reordered_incident(workload, evidence, window, assessment, reasoner, cache_probe):
        incident = build_incident(workload, evidence, window, assessment, mock_finding)
        incident["proposed_actions"].reverse()
        return incident

    scheduled = end
    with patch.object(operator_runtime, "clock", return_value=scheduled + timedelta(seconds=5)), \
            patch.object(operator_runtime, "build_incident", side_effect=reordered_incident), \
            patch.dict("os.environ", {"TELEMETRY_TABLE": "fixture"}):
        assert runtime.investigate({"time": scheduled.isoformat(), "offset": 0}) == "anomaly"
    runtime.response.prepare.assert_not_called()
    queued_state = runtime.journal.put.call_args.args[1]
    assert runtime.journal.put.call_args.args[0] == "watcher_state"
    assert runtime.journal.put.call_args.args[2] == "attribute_not_exists(window_end) OR window_end < :end"
    assert len(json.loads(queued_state["document"])["pending_investigations"]) == 1

    settled_time = scheduled + MINUTE
    runtime.journal.read.side_effect = lambda key: queued_state if key == "watcher_state" else {}
    with patch.object(operator_runtime, "clock", return_value=settled_time + timedelta(seconds=5)), \
            patch.object(operator_runtime, "build_incident", side_effect=reordered_incident), \
            patch.dict("os.environ", {"TELEMETRY_TABLE": "fixture"}):
        runtime.investigate({"time": settled_time.isoformat(), "offset": 0})
    assert runtime.response.prepare.call_args.args[1] == selected
    print("Scheduled runtime queued provisional anomaly, settled after 60s, and used ranked selection with reversed drafts.")


def check_scope(workload):
    client = Mock()
    client.get_web_acl.return_value = {"WebACL": {"ARN": ACL, "Rules": []}, "LockToken": "fixture"}
    client.get_web_acl_for_resource.return_value = {"WebACL": {"ARN": ACL}}
    adapter = RegionalRateLimit(client, workload, ACL,
                               f"arn:aws:apigateway:{workload.aws_region}::/restapis/stubapi/stages/{STAGE}")
    for scope, expected_method in (("login", "POST"), ("catalog", "GET")):
        proposal = {"type": "waf_rate_limit", "route_group": scope, "target_ref": workload.workload_id,
                    "action_id": "fixture:" + scope, "parameters": {"requests_per_minute": 10, "aggregation": "source_ip"},
                    "ttl_seconds": 300, "reversible": True, "requires_approval": True}
        rule = adapter.snapshot(proposal).desired["Statement"]["RateBasedStatement"]["ScopeDownStatement"]
        method, paths = rule["AndStatement"]["Statements"]
        actual_paths = tuple((entry["ByteMatchStatement"]["PositionalConstraint"],
                              entry["ByteMatchStatement"]["SearchString"])
                             for entry in paths["OrStatement"]["Statements"])
        matcher = rate_scope(workload, scope, STAGE)
        assert actual_paths == matcher.paths and method["ByteMatchStatement"]["SearchString"] == matcher.method
        for prefix in ("", f"/{STAGE}"):
            path = prefix + workload.routes[scope]
            for method_name, uri, expected in (
                (expected_method, path, True),
                (expected_method, path + "/child", scope == "catalog"),
                (expected_method, path + "-other", False),
                ("OPTIONS", path, False),
                ("GET" if scope == "login" else "POST", path, False),
            ):
                assert matcher.matches(method_name, uri) == expected
                event = normalize_waf({
                    "action": "ALLOW", "timestamp": 1000,
                    "httpRequest": {"uri": uri, "httpMethod": method_name, "clientIp": "192.0.2.1"},
                }, workload, STAGE, b"local-test-key")
                assert (event.rate_scope == scope) == expected
    client.update_web_acl.assert_not_called()
    print("Actual rule shape and replay scope agree for exact paths, descendants, stage forms, and methods.")


def check_watcher(workload, end):
    start = end - 18 * MINUTE
    rows = []
    profiles = ["normal"] * 5 + ["flood"] * 6 + ["normal"] * 2 + ["flood", "scrape", "normal"]
    for index, profile in enumerate(profiles):
        for row in journey_fixture(profile, workload, start + index * MINUTE, 800 + index, index < 5):
            rows.append(normalize_app(row, workload, fixture_path=workload.routes[row["route_group"]]))
    state = {}
    decisions = []
    initial_baseline = None
    with sqlite3.connect(":memory:") as store:
        for index in range(5, len(profiles)):
            window = Window(start + (index - 5) * MINUTE, start + (index + 1) * MINUTE)
            evidence = aggregate(window, workload, rows, [], {"source": "offline_fixture", "app": {"truncated": False}},
                                 retain_replay=True)
            assessment = assess_window(workload, evidence, window, state)
            state = assessment.state
            decisions.append(assessment.decision)
            result = investigate(workload, evidence, window, store)
            assert result["decision"] == assessment.decision
            if index == 5:
                initial_baseline = deepcopy(state["healthy_minutes"])
            if index <= 10:
                assert state["healthy_minutes"] == initial_baseline
                assert state["signal_streaks"]["login_failures"] == index - 4
            if index == 11:
                assert state["healthy_minutes"] == initial_baseline and state["recovery_streak"] == 1
            if index == 12:
                assert state["healthy_minutes"] != initial_baseline and not state["recovering"]
            if index == 14:
                assert assessment.decision == "anomaly" and "scraping" in assessment.hypotheses
                assert state["signal_streaks"]["catalog_concentration"] == 1
            assert investigate(workload, evidence, window, store)["decision"] == "duplicate"
        stale_window = Window(window.start - MINUTE, window.end - MINUTE)
        assert assess_window(workload, evidence, stale_window, state).decision == "stale"
        next_window = Window(window.start + MINUTE, window.end + MINUTE)
        truncated = aggregate(next_window, workload, rows, [], {
            "source": "offline_fixture", "app": {"truncated": True},
        }, retain_replay=True)
        insufficient = assess_window(workload, truncated, next_window, state)
        assert insufficient.decision == "insufficient_evidence" and insufficient.state["signal_streaks"] == {}
        assert insufficient.state["healthy_minutes"] == state["healthy_minutes"]
        gap_window, gap_evidence = fixture_window("flood", workload, window.end + 3 * MINUTE, 72)
        gap = assess_window(workload, gap_evidence, gap_window, state)
        assert gap.state["signal_streaks"]["login_failures"] == gap.state["anomaly_streak"] == 1
        assert gap.state["healthy_minutes"] == state["healthy_minutes"]
        stricter = replace(workload, detection=replace(workload.detection, minimum_requests=100))
        assert assess_window(stricter, gap_evidence, gap_window, {}).decision == "insufficient_evidence"
    assert decisions[:6] == ["anomaly", "cooldown", "cooldown", "cooldown", "cooldown", "anomaly"]
    print("Consecutive sustained flood, freeze, recovery, distinct scraping cooldown and duplicate windows passed.")


def check_cache(workload, end):
    window, evidence = fixture_window("slow", workload, end, 24)

    def slow_finding(blocks, usage):
        return json.dumps({"confidence": .9, "severity": "high", "summary": "Fixture dependency slowdown.",
                           "evidence_refs": ["catalog"], "hypotheses": [
                               {"type": "slow_database", "assessment": "supported", "reason": "Dependency p95 rose.",
                                "evidence_refs": ["catalog"]}]})

    assessment = assess_window(workload, evidence, window, {})
    incident = build_incident(workload, evidence, window, assessment, slow_finding,
                              lambda: probe_isolated_storefront(workload))
    cache = next(row for row in incident["sandbox_results"] if row["method"] == "cache_eligibility")
    assert cache["estimate"]["catalog_read_sample_n"] == 24
    assert cache["reason"] == "isolated_probe_only" and not incident["selected_action"]
    print("Cache replay used all 24 catalog observations; isolated cache probe stayed ineligible.")


def main():
    workload = Workload.load()
    end = datetime.now(timezone.utc).replace(second=0, microsecond=0) - MINUTE
    check_replay(workload, end)
    check_scope(workload)
    check_watcher(workload, end)
    check_cache(workload, end)


if __name__ == "__main__":
    main()
