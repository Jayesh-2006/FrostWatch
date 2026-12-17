import argparse
from contextlib import closing
from dataclasses import replace
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sqlite3
from time import sleep
from types import SimpleNamespace

from frostwatch.intelligence import investigate
from frostwatch.sandbox import SANDBOX_SAMPLE_LIMIT
from frostwatch.telemetry import Evidence, Window, aggregate, normalize_app
from frostwatch.watcher import BASELINE_MINUTES
from frostwatch.workload import Workload
from infrastructure.settings import PROFILE
from simulator.run import PROFILES, offline_requests


def fixture_window(name, workload, end, count=None, seed=7, *, journeys=False):
    """Assemble five normal baseline minutes and a held-out observation minute."""
    start = end - timedelta(minutes=BASELINE_MINUTES + 1)
    rows = []
    for index in range(BASELINE_MINUTES + 1):
        baseline = index < BASELINE_MINUTES
        if journeys:
            from simulator.refinement import journey_fixture
            rows.extend(normalize_app(row, workload) for row in journey_fixture(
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
            rows.append(normalize_app(record, workload))
    window = Window(start, end)
    replay_workload = replace(workload, sample_limit_per_minute=SANDBOX_SAMPLE_LIMIT)
    return window, aggregate(window, replay_workload, rows, [], {
        "source": "offline_fixture", "app": {"truncated": False}, "waf": {"available": False},
    })


def captured(path: Path):
    payload = json.loads(path.read_text(encoding="utf-8-sig"))
    summary = payload["summary"]
    summary["coverage"] = {**summary["coverage"], "source": "imported_capture"}
    return (Window(datetime.fromisoformat(summary["window_start"]), datetime.fromisoformat(summary["window_end"])),
            Evidence(summary, payload["minutes"], {}))


def latest_minute(lag):
    return (datetime.now(timezone.utc) - timedelta(seconds=lag)).replace(second=0, microsecond=0)


def emit(result):
    print(json.dumps(result, allow_nan=False), flush=True)


def main():
    parser = argparse.ArgumentParser(description="Run the read-only Frostwatch Watcher and investigation pipeline.")
    parser.add_argument("mode", choices=("evaluate", "evaluate-refinement", "compare-models", "capture", "live"))
    parser.add_argument("--capture", type=Path, default=Path(".local/demo-live-telemetry.json"))
    parser.add_argument("--profile", default=PROFILE)
    parser.add_argument("--bedrock", action="store_true")
    parser.add_argument("--model", choices=("micro", "lite"), help="Override the Sydney Bedrock model.")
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
    if args.probe_local_cache and args.mode not in {"evaluate", "evaluate-refinement"}:
        parser.error("Use the isolated cache probe only with offline evaluation.")
    use_bedrock = args.bedrock or args.model is not None or args.mode == "compare-models"
    workload = Workload.load()
    session, reasoner = None, None
    if use_bedrock or args.mode == "live":
        from infrastructure.aws_session import session_for
        session = session_for(args.profile)
        if session.region_name != workload.aws_region:
            parser.error("Profile Region must match the workload Region.")
    if use_bedrock:
        from frostwatch.bedrock_analyst import BedrockAnalyst, DEFAULT_MODEL
        if args.mode == "compare-models":
            models = {name: BedrockAnalyst(session, name) for name in ("micro", "lite")}
            end = latest_minute(0)
            for scenario in ("flash", "flood", "scrape", "slow", "mixed"):
                count = 24 if scenario == "slow" else 72
                window, evidence = fixture_window(scenario, workload, end, count)
                for name, model in models.items():
                    with closing(sqlite3.connect(":memory:")) as store:
                        result = investigate(workload, evidence, window, store, model)
                    emit({"scenario": scenario, "model": name, "requests": count, **result})
            return
        reasoner = BedrockAnalyst(session, args.model or DEFAULT_MODEL)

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
        replay_workload = replace(workload, sample_limit_per_minute=SANDBOX_SAMPLE_LIMIT)
        while True:
            end = latest_minute(args.lag_seconds)
            window = Window(end - timedelta(minutes=BASELINE_MINUTES + 1), end)
            evidence = provider.query(window, replay_workload, replay_keys=True)
            emit(investigate(workload, evidence, window, store, reasoner))
            if not args.watch:
                break
            next_tick = latest_minute(args.lag_seconds) + timedelta(minutes=1, seconds=args.lag_seconds)
            sleep(max(0, (next_tick - datetime.now(timezone.utc)).total_seconds()))


if __name__ == "__main__":
    main()

