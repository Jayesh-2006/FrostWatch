"""Targeted offline tests through the installed Strands and Bedrock SDK with stubbed responses."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import json
from time import monotonic
from types import SimpleNamespace
from unittest.mock import Mock, patch

import boto3
from botocore.stub import Stubber
from strands.models import BedrockModel

from frostwatch.bedrock_analyst import AdaptiveBedrockAnalyst, BedrockAnalyst, InferenceBudget
from frostwatch.intelligence import build_incident
from frostwatch.watcher import assess_window
from frostwatch.workload import Workload
from infrastructure import operator_runtime
from infrastructure.operator_journal import Conflict
from scripts import investigate

WORKLOAD = Workload.load()
END = datetime.now(timezone.utc).replace(second=0, microsecond=0)
SESSION = boto3.Session(aws_access_key_id="local-stub", aws_secret_access_key="local-stub",
                        region_name=WORKLOAD.aws_region)


def case(name, held_out=False):
    window, evidence = investigate.fixture_window(name, WORKLOAD, END, 24 if name == "slow" else 72,
                                                  seed=81391 if held_out else 7, journeys=held_out)
    return evidence, window, assess_window(WORKLOAD, evidence, window, {})


def hypothesis(name, ref, *, assessment="supported"):
    field = "conflict" if assessment == "contradicted" else "support"
    return {"type": name, "assessment": assessment, "reason": "Observed comparison.", field: [ref]}


def finding(*hypotheses, abstain=False):
    return {"confidence": .85, "uncertainty": "Limited observation window.", "abstain": abstain,
            "hypotheses": list(hypotheses)}


def response(*tools):
    return {"output": {"message": {"role": "assistant", "content": [
        {"toolUse": {"toolUseId": f"stub-{index}-{name}", "name": name, "input": arguments}}
        for index, (name, arguments) in enumerate(tools)
    ]}}, "stopReason": "tool_use", "usage": {"inputTokens": 100, "outputTokens": 100, "totalTokens": 200},
            "metrics": {"latencyMs": 10}}


def run(trial, replies, *, fixed=False, reserve=None, deadline=None, client_error=None):
    reasoner = BedrockAnalyst(SESSION) if fixed else AdaptiveBedrockAnalyst(SESSION, reserve=reserve, deadline=deadline)
    # The SDK Stubber intercepts Converse before HTTP transport.
    reasoner.model = BedrockModel(boto_session=SESSION, model_id=reasoner.model_id, streaming=False,
                                 max_tokens=1100 if fixed else 1500)
    with Stubber(reasoner.model.client) as stub:
        for reply in replies:
            stub.add_response("converse", response(*reply))
        if client_error:
            stub.add_client_error("converse", service_error_code=client_error, http_status_code=408)
        incident = build_incident(WORKLOAD, *trial, reasoner)
        stub.assert_no_pending_responses()
    return incident


def observed(incident, source="rules"):
    assert incident["analysis_source"] == source, incident.get("analysis_error")
    assert incident["state"] == "OBSERVED" and incident["selected_action"] is None


def main():
    flood = case("flood")
    bot = hypothesis("bot_flood", "L1")
    submit = ("submit_finding", finding(bot))
    reserved = Mock(return_value=True)
    early = run(flood, [[submit]], reserve=reserved)
    assert early["primary_type"] == "bot_flood" and early["evidence_sufficiency"] == "sufficient"
    assert early["model_usage"]["model_calls"] == 1 and reserved.call_count == 1
    assert early["model_usage"]["evidence_reads"] == 0 and early["model_usage"]["tool_calls"] == 1
    observed(early, "bedrock")  # Synthetic identity cannot clear a WAF rate candidate.
    print("Early completion: one model turn, initial evidence only, one charged attempt.")

    mixed = case("mixed", held_out=True)
    scrape = hypothesis("scraping", "C1")
    slow = hypothesis("slow_database", "D1", assessment="contradicted")
    surge = hypothesis("genuine_surge", "T1", assessment="possible")
    surge["conflict"] = ["L1", "C1"]
    followup = run(mixed, [
        [("route_behavior", {"route": "login"}), ("route_behavior", {"route": "catalog"})],
        [("dependency_health", {}), ("waf_observations", {}), ("traffic_history", {})],
        [("submit_finding", finding(bot, scrape, slow, surge))],
    ])
    assert followup["primary_type"] == "mixed" and followup["model_usage"]["model_calls"] == 3
    assert followup["model_usage"]["evidence_reads"] == 5 and followup["model_usage"]["tool_calls"] == 6
    ledger = {row["id"]: row for row in followup["investigation_evidence"]}
    assert ledger["waf"]["metrics"]["current"]["waf_requests"] is None
    assert len(ledger["traffic"]["healthy_minutes"]) == WORKLOAD.window_minutes
    assert "client_coverage" in ledger["login"]["metrics"]["current"]
    assert "waf_unavailable" in followup["hypotheses"][1]["limitations"]
    assert followup["hypotheses"][2]["conflicting_evidence_refs"] == ["catalog"]
    assert followup["hypotheses"][3]["conflicting_evidence_refs"] == ["login", "catalog"]
    assert not followup["hypothesis_validation"]
    assert set(ledger["catalog"]["comparisons"]) == {"C1", "D1"}
    for item in followup["hypotheses"]:
        for measurement in item["measurements"]:
            block = ledger[measurement["evidence_ref"]]["metrics"]
            assert all(measurement[side] == block[side][measurement["metric"]] for side in ("current", "baseline"))
    serialized = json.dumps(followup["investigation_evidence"])
    assert all(not value or value not in serialized for row in mixed[0].replay
               for value in (row.request_id, row.client_id, row.session_id, row.edge_rate_key))
    observed(followup, "bedrock")
    print("Mixed investigation: three model turns, five targeted queries, measured support and conflict refs.")

    abstained = run(flood, [[("submit_finding", finding(abstain=True))]])
    observed(abstained, "bedrock")
    assert abstained["primary_type"] == "unknown" and abstained["abstain"]
    assert abstained["confidence"] == .85 and abstained["evidence_sufficiency"] == "insufficient"
    print("Explicit abstention: high qualitative confidence cannot produce a change proposal.")

    unsupported_slow = hypothesis("slow_database", "D1")
    hallucinated = hypothesis("scraping", "C99")
    partial = run(flood, [[("submit_finding", finding(bot, unsupported_slow, hallucinated))]])
    assert partial["primary_type"] == "bot_flood" and partial["evidence_sufficiency"] == "partial"
    assert [item["type"] for item in partial["hypotheses"]] == ["bot_flood"]
    assert {row["type"] for row in partial["hypothesis_validation"]} == {"slow_database", "scraping"}
    assert all(draft["route_group"] != "catalog" for draft in partial["proposed_actions"])

    assert partial["evidence_refs"] == ["login"]
    for invalid in (scrape, unsupported_slow, hallucinated, hypothesis("bot_flood", "C1"),
                    hypothesis("bot_flood", "L1", assessment="contradicted"),
                    {**bot, "conflict": ["L1"]}, {**bot, "conflict": ["T1"]},
                    {**bot, "measurements": []}):
        rejected = run(flood, [[("submit_finding", finding(invalid))]])
        observed(rejected)
        assert rejected["analysis_error"] == "no_valid_hypotheses", rejected["analysis_error"]
    for finding_input in (finding(bot, bot), finding(bot, hypothesis("bot_flood", "L1", assessment="contradicted"))):
        observed(run(flood, [[("submit_finding", finding_input)]]))
    thin = deepcopy(mixed)
    catalog = next(block for block in thin[2].blocks if block["id"] == "catalog")
    catalog["metrics"]["baseline"]["rapid_repeat_requests"] = None
    catalog["metrics"]["baseline"]["top_client_share"] = None
    observed(run(thin, [[("submit_finding", finding(scrape))]]))
    incomplete = deepcopy(flood)
    incomplete[0].summary["coverage"]["app"] = {"truncated": True}
    observed(run(incomplete, [[submit]]))
    low = run(flood, [[("submit_finding", {**finding(bot), "confidence": .64})]])
    assert low["analysis_source"] == "bedrock" and len(low["proposed_actions"]) == 1
    malformed = finding(bot)
    malformed["confidence"] = 1.5
    observed(run(flood, [[("submit_finding", malformed)]]))
    print("Independent hypothesis validation: unsupported and wrong claims withheld; hidden refs and malformed findings failed closed.")

    repeated = run(flood, [[("route_behavior", {"route": "login"})], [("route_behavior", {"route": "login"})]])
    observed(repeated)
    assert repeated["analysis_error"] == "repeated_evidence_query" and repeated["model_usage"]["evidence_reads"] == 1
    invalid_argument = run(flood, [[("route_behavior", {"route": "checkout"})]])
    observed(invalid_argument)
    assert invalid_argument["analysis_error"] == "invalid_tool_arguments"
    combined = run(flood, [[("waf_observations", {}), submit]])
    observed(combined)
    assert combined["analysis_error"] == "invalid_submission_batch"
    overflow = run(flood, [[("traffic_history", {})] * 7])
    observed(overflow)
    assert overflow["analysis_error"] == "tool_call_budget" and overflow["model_usage"]["tool_calls"] == 0
    print("Repeated/invalid queries, mixed submission batch and oversized tool batch denied.")

    exhausted = run(flood, [[("route_behavior", {"route": "login"})], [("route_behavior", {"route": "catalog"})],
                            [("dependency_health", {})], [("waf_observations", {})]])
    observed(exhausted)
    assert exhausted["analysis_error"] == "model_call_budget" and exhausted["model_usage"]["model_calls"] == 4
    reserve = Mock(side_effect=[True, False])
    daily = run(flood, [[("route_behavior", {"route": "login"})]], reserve=reserve)
    observed(daily)
    assert daily["analysis_error"] == "daily_model_call_budget" and daily["model_usage"]["model_calls"] == 1
    expired = run(flood, [], deadline=monotonic() + 1)
    observed(expired)
    assert expired["analysis_error"] == "investigation_time_budget" and expired["model_usage"]["model_calls"] == 0
    timed_out = run(flood, [], client_error="ModelTimeoutException")
    observed(timed_out)
    assert timed_out["model_usage"]["model_calls"] == 1
    with patch("frostwatch.investigation.MAX_EVIDENCE_CHARS", 1000):
        oversized = run(flood, [])
        observed(oversized)
        assert oversized["analysis_error"] == "evidence_size_budget" and oversized["model_usage"]["model_calls"] == 0

    budget = InferenceBudget(4, monotonic() + 42, Mock(return_value=True))
    event = SimpleNamespace(cancel=False, projected_input_tokens=8001)
    budget.consume(event)
    assert event.cancel == "model_input_budget" and budget.calls == 0
    with patch("frostwatch.bedrock_analyst.monotonic", side_effect=[0, 34]):
        budget = InferenceBudget(4, 42, Mock(return_value=True))
        event = SimpleNamespace(cancel=False)
        budget.consume(event)
        assert event.cancel == "investigation_time_budget" and budget.calls == 1
    budget = InferenceBudget(4, monotonic() + 42)
    budget.consume(SimpleNamespace(cancel=False))
    budget.before_send()
    try:
        budget.before_send()
    except ValueError as exc:
        assert str(exc) == "unreserved_model_request"
    else:
        raise AssertionError("unreserved transport retry allowed")
    print("Four-call ceiling, daily denial, time precheck, SDK timeout, evidence size, input and transport guards passed.")

    fixed_finding = {"confidence": .85, "severity": "high", "summary": "Fixture investigation.",
                     "evidence_refs": ["login"], "hypotheses": [
                         {"type": "bot_flood", "assessment": "supported", "reason": "Failures increased.",
                          "evidence_refs": ["login"]}]}
    fixed = run(flood, [[("read_evidence", {})], [("submit_finding", fixed_finding)]], fixed=True)
    assert fixed["primary_type"] == "bot_flood" and fixed["model_usage"]["model_calls"] == 2
    assert fixed["model_usage"]["strategy"] == "fixed"
    print("Previous fixed two-turn Analyst and parser remain available.")

    check_daily_accounting()
    check_evaluation_interface()


def check_daily_accounting():
    runtime = operator_runtime.Runtime.__new__(operator_runtime.Runtime)
    journal = Mock()
    runtime.journal = journal
    records = {}
    journal.read.side_effect = lambda key: deepcopy(records.get(key, {}))
    journal.put.side_effect = lambda key, values, condition, expected: (key, values, condition, expected)

    def write(operations):
        key, values, condition, expected = operations[0]
        previous = records.get(key, {})
        for field in ("model_calls", "investigations"):
            if field in previous:
                assert f"{field} = :{field}" in condition
                assert expected[f":{field}"] == previous[field]
            else:
                assert f"attribute_not_exists({field})" in condition
        records[key] = values

    journal.write.side_effect = write
    date = END.date().isoformat()
    records["model#" + date] = {"investigations": 5}
    with patch.object(operator_runtime, "clock", return_value=END):
        assert runtime.reserve_model_call() and runtime.reserve_model_call()
        assert not runtime.reserve_model_call()
        assert records["model#" + date]["model_calls"] == 2
    with patch.object(operator_runtime, "clock", return_value=END + timedelta(days=1)):
        assert all(runtime.reserve_model_call() for _ in range(12))
        assert not runtime.reserve_model_call()
    with patch.object(operator_runtime, "clock", return_value=END + timedelta(days=2)):
        journal.write.side_effect = Conflict("fixture_race")
        assert not runtime.reserve_model_call()
    print("Daily accounting: legacy reservations charged, 12 new calls/day maximum, UTC reset and conflict fail closed.")


def check_evaluation_interface():
    # Exercise strategy dispatch without creating any cloud session or model.
    output = []
    with patch("sys.argv", ["investigate", "compare-strategies", "--bedrock", "--scenario", "flood"]), \
            patch("infrastructure.aws_session.session_for", return_value=SimpleNamespace(region_name=WORKLOAD.aws_region)), \
            patch.object(investigate, "make_reasoner", return_value=None) as factory, \
            patch.object(investigate, "emit", side_effect=output.append):
        investigate.main()
    assert [row["strategy"] for row in output] == ["rules", "fixed", "adaptive"]
    assert [call.args[2] for call in factory.call_args_list] == ["rules", "fixed", "adaptive"]
    assert len({row["incident"]["incident_id"] for row in output}) == 1
    print("Comparison interface supplies all three strategies with identical fixture evidence.")


if __name__ == "__main__":
    main()
