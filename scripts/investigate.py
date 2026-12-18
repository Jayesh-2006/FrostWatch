import argparse
from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sqlite3
from time import sleep
from types import SimpleNamespace

from frostwatch.intelligence import investigate
from frostwatch.telemetry import Evidence, Window, aggregate, normalize_app
from frostwatch.workload import Workload
from infrastructure.settings import PROFILE
from simulator.run import PROFILES, offline_requests


def fixture_window(name, workload, end, count=None, seed=7, *, journeys=False):
    """Assemble five normal baseline minutes and a held-out observation minute."""
    start = end - timedelta(minutes=workload.window_minutes + 1)
    rows = []
    for index in range(workload.window_minutes + 1):
        baseline = index < workload.window_minutes
        if journeys:
            from simulator.refinement import journey_fixture
            rows.extend(normalize_app(row, workload, fixture_path=workload.routes[row["route_group"]]) for row in journey_fixture(
                name, workload, start + timedelta(minutes=index), seed + index, baseline))
            continue
        count_here = 24 if baseline else count
        telemetry, _ = offline_requests(SimpleNamespace(
            seed=100 + index if baseline else seed,
            requests=count_here, profile_name="normal" if baseline else name,
        ), workload)
        for record in telemetry:
            stamp = datetime.fromisoformat(record["timestamp"])
            record["timestamp"] = (start + timedelta(minutes=index, seconds=stamp.second,
                                                     microseconds=stamp.microsecond)).isoformat()
            rows.append(normalize_app(record, workload, fixture_path=workload.routes[record["route_group"]]))
    window = Window(start, end)
    return window, aggregate(window, workload, rows, [], {
        "source": "offline_fixture", "app": {"truncated": False}, "waf": {"available": False},
    }, retain_replay=True)


def captured(path: Path):
    payload = json.loads(path.read_text(encoding="utf-8-sig"))
    summary = payload["summary"]
    summary["coverage"] = {**summary["coverage"], "source": "imported_capture", "replay": {
        "complete": False, "reason": "complete_replay_unavailable",
        "rate_complete": False, "rate_reason": "complete_replay_unavailable", "retained_events": 0,
    }}
    return (Window(datetime.fromisoformat(summary["window_start"]), datetime.fromisoformat(summary["window_end"])),
            Evidence(summary, payload["minutes"], {}))


def latest_minute(lag):
    return (datetime.now(timezone.utc) - timedelta(seconds=lag)).replace(second=0, microsecond=0)


def emit(result):
    print(json.dumps(result, allow_nan=False), flush=True)


def make_reasoner(session, model, strategy):
    if strategy == "rules":
        return None
    from frostwatch.bedrock_analyst import AdaptiveBedrockAnalyst, BedrockAnalyst, DEFAULT_MODEL
    analyst = AdaptiveBedrockAnalyst if strategy == "adaptive" else BedrockAnalyst
    return analyst(session, model or DEFAULT_MODEL)


def main():
    parser = argparse.ArgumentParser(description="Run the read-only Frostwatch Watcher and investigation pipeline.")
    parser.add_argument("mode", choices=("evaluate", "evaluate-refinement", "compare-models",
                                         "compare-strategies", "capture", "live"))
    parser.add_argument("--capture", type=Path, default=Path(".local/demo-live-telemetry.json"))
    parser.add_argument("--profile", default=PROFILE)
    parser.add_argument("--bedrock", action="store_true")
    parser.add_argument("--model", choices=("micro", "lite"), help="Override the Sydney Bedrock model.")
    parser.add_argument("--strategy", choices=("rules", "fixed", "adaptive"),
                        help="Choose the fixed two-turn baseline or adaptive Analyst for model-enabled runs.")
    parser.add_argument("--scenario", choices=PROFILES, action="append",
                        help="Restrict a strategy comparison to specific offline scenarios.")
    parser.add_argument("--fixture-suite", choices=("existing", "held_out"), default="held_out",
                        help="Fixture suite for a strategy comparison.")
    parser.add_argument("--probe-local-cache", action="store_true",
                        help="Probe a throwaway in-memory storefront for cached-read drafts in evaluate mode.")
    parser.add_argument("--watch", action="store_true", help="Run once per complete minute in live mode.")
    parser.add_argument("--db", type=Path, default=Path(".local/intelligence.sqlite3"))
    parser.add_argument("--lag-seconds", type=int, default=120)
    args = parser.parse_args()
    if not 0 <= args.lag_seconds <= 600 or (args.watch and args.mode != "live"):
        parser.error("Use 0–600 seconds of lag and use --watch only in live mode.")
    if args.mode == "compare-models" and args.model:
        parser.error("compare-models always runs both models.")
    if args.mode == "compare-strategies" and (not args.bedrock or args.strategy):
        parser.error("compare-strategies requires --bedrock and always runs rules, fixed and adaptive.")
    if args.scenario and args.mode != "compare-strategies":
        parser.error("--scenario is for compare-strategies.")
    if args.probe_local_cache and args.mode not in {"evaluate", "evaluate-refinement", "compare-strategies"}:
        parser.error("Use the isolated cache probe only with offline evaluation.")
    use_bedrock = args.bedrock or args.model is not None or args.mode == "compare-models"
    if ((args.strategy == "rules" and use_bedrock)
            or (args.strategy in {"fixed", "adaptive"} and not use_bedrock)):
        parser.error("Model strategies require explicit --bedrock or --model; rules use neither.")
    strategy = args.strategy or ("fixed" if args.mode == "compare-models" else "adaptive" if use_bedrock else "rules")
    workload = Workload.load()
    session, reasoner = None, None
    if use_bedrock or args.mode == "live":
        from infrastructure.aws_session import session_for
        session = session_for(args.profile)
        if session.region_name != workload.aws_region:
            parser.error("Profile Region must match the workload Region.")
    if use_bedrock:
        if args.mode == "compare-models":
            models = {name: make_reasoner(session, name, strategy) for name in ("micro", "lite")}
            end = latest_minute(0)
            for scenario in ("flash", "flood", "scrape", "slow", "mixed"):
                count = 24 if scenario == "slow" else 72
                window, evidence = fixture_window(scenario, workload, end, count)
                for name, model in models.items():
                    with closing(sqlite3.connect(":memory:")) as store:
                        result = investigate(workload, evidence, window, store, model)
                    emit({"scenario": scenario, "model": name, "strategy": strategy, "requests": count, **result})
            return
        if args.mode == "compare-strategies":
            reasoners = {name: make_reasoner(session, args.model, name) for name in ("rules", "fixed", "adaptive")}
            cache_probe = None
            if args.probe_local_cache:
                from functools import partial
                from infrastructure.sandbox_cache import probe_isolated_storefront
                cache_probe = partial(probe_isolated_storefront, workload)
            end = latest_minute(0)
            held_out = args.fixture_suite == "held_out"
            for scenario in dict.fromkeys(args.scenario or PROFILES):
                count = 24 if scenario in {"normal", "slow"} else 72
                window, evidence = fixture_window(scenario, workload, end, count,
                                                  seed=81391 if held_out else 7, journeys=held_out)
                for name, model_reasoner in reasoners.items():
                    with closing(sqlite3.connect(":memory:")) as store:
                        result = investigate(workload, evidence, window, store, model_reasoner, cache_probe)
                    emit({"suite": args.fixture_suite, "scenario": scenario, "strategy": name,
                          "model": (args.model or "micro") if name != "rules" else None,
                          "requests": evidence.minutes[-1]["app_requests"], **result})
            return
        reasoner = make_reasoner(session, args.model, strategy)

    if args.mode == "evaluate-refinement":
        from functools import partial
        cache_probe = None
        if args.probe_local_cache:
            from infrastructure.sandbox_cache import probe_isolated_storefront
            cache_probe = partial(probe_isolated_storefront, workload)
        end = latest_minute(0)
        for suite in ("existing", "held_out"):
            for name in ("flash", "flood", "scrape", "slow", "mixed"):
                count = 24 if name == "slow" else 72
                window, evidence = fixture_window(
                    name, workload, end, count, seed=7 if suite == "existing" else 81391,
                    journeys=suite == "held_out",
                )
                with closing(sqlite3.connect(":memory:")) as store:
                    result = investigate(workload, evidence, window, store, reasoner, cache_probe)
                emit({"suite": suite, "scenario": name, "requests": evidence.minutes[-1]["app_requests"], **result})
        return

    if args.mode == "evaluate":
        cache_probe = None
        if args.probe_local_cache:
            from infrastructure.sandbox_cache import probe_isolated_storefront
            from functools import partial
            cache_probe = partial(probe_isolated_storefront, workload)
        for name in PROFILES:
            count = 24 if name in {"normal", "slow"} else 72
            window, evidence = fixture_window(name, workload, latest_minute(0), count)
            with closing(sqlite3.connect(":memory:")) as store:
                result = investigate(workload, evidence, window, store, reasoner, cache_probe)
            emit({"scenario": name, "requests": count, **result})
        return

    args.db.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(args.db, timeout=60)) as store:
        if args.mode == "capture":
            window, evidence = captured(args.capture)
            emit(investigate(workload, evidence, window, store, reasoner))
            return

        from frostwatch.aws_telemetry import CloudWatchEvidence
        from infrastructure.aws_session import Deployment
        outputs = Deployment.load(session, workload).outputs
        provider = CloudWatchEvidence(session.client("logs"), outputs["AppLogGroup"], outputs["WafLogGroup"],
                                      outputs["WebAclArn"], outputs["ApiStage"], outputs["RestApiId"])
        while True:
            end = latest_minute(args.lag_seconds)
            window = Window(end - timedelta(minutes=workload.window_minutes + 1), end)
            evidence = provider.query(window, workload, replay_keys=True)
            emit(investigate(workload, evidence, window, store, reasoner))
            if not args.watch:
                break
            next_tick = latest_minute(args.lag_seconds) + timedelta(minutes=1, seconds=args.lag_seconds)
            sleep(max(0, (next_tick - datetime.now(timezone.utc)).total_seconds()))


if __name__ == "__main__":
    main()

