import argparse
import asyncio
from collections import Counter
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import random
import re
from threading import Lock
from time import monotonic, sleep
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import UUID, uuid4

from frostwatch.workload import Workload
from infrastructure.settings import PROFILE


PROFILES = ("normal", "flash", "slow", "flood", "scrape", "mixed")
HTTP_PROFILES = {"normal", "flash", "slow"}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request_health_or_catalog(url: str, request_id: str, client: str, *, failed_login=False) -> dict:
    headers = {"X-Demo-Client-ID": client, "User-Agent": "Frostwatch-Smoke/1.0", "Accept": "application/json"}
    data = None
    if failed_login:
        headers["Content-Type"] = "application/json"
        data = json.dumps({"username": "fw-invalid-" + request_id, "password": "invalid-demo-password"}).encode()
    request = Request(url, headers=headers, data=data)
    started = monotonic()
    try:
        with build_opener(NoRedirect()).open(request, timeout=9) as response:
            status = response.status
            returned_id = response.headers.get("X-Request-Id") or response.headers.get("x-amzn-RequestId")
    except HTTPError as error:
        with error:
            status = error.code
            returned_id = error.headers.get("X-Request-Id") or error.headers.get("x-amzn-RequestId")
    except (URLError, TimeoutError):
        status, returned_id = None, None
    return {"request_id": request_id, "response_request_id": returned_id, "status": status,
            "elapsed_ms": round((monotonic() - started) * 1000, 1)}


async def live_requests(args, workload: Workload, outputs: dict, *, stopped=lambda: False,
                        on_result=lambda _result: None) -> list[dict]:
    count, rate = args.requests, args.rps
    rng = random.Random(args.seed)
    run_id = uuid4().hex[:10]
    pool = asyncio.Semaphore(4)
    pace = Lock()
    next_send = monotonic()
    base = outputs["BaseUrl"].rstrip("/")
    catalog = outputs["AppMode"] == "demo"
    paths = {group: workload.routes[group] for group in ("health", "catalog", "login")}
    if args.profile_name in {"flood", "scrape", "mixed"} and not catalog:
        raise ValueError("Abuse scenarios require the registered demo application.")
    if any(not re.fullmatch(r"/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*", path) for path in paths.values()):
        raise ValueError("Live route paths must be simple relative REST routes.")
    if args.profile_name == "slow":
        await asyncio.sleep(1.1)

    def paced_request(group, request_id, client):
        nonlocal next_send
        with pace:
            while next_send > monotonic():
                sleep(max(0.001, next_send - monotonic()))
            next_send = monotonic() + 1 / rate
        if stopped():
            return None
        if group == "login":
            return request_health_or_catalog(base + paths[group], request_id, client, failed_login=True)
        return request_health_or_catalog(base + paths[group], request_id, client)

    async def send(group, request_id, client, profile):
        async with pool:
            if stopped():
                return None
            result = await asyncio.to_thread(paced_request, group, request_id, client)
            if result is None:
                return None
            result = {**result, "route_group": group, "profile": profile}
            on_result(result)
            return result

    tasks = []
    for index in range(count):
        if stopped():
            break
        profile = args.profile_name
        if profile == "mixed":
            profile = ("flood", "scrape", "flood", "scrape", "normal")[index % 5]
        if profile == "flood":
            group, client = "login", f"fw-{run_id}-0"
        elif profile == "scrape":
            group, client = "catalog", f"fw-{run_id}-0"
        else:
            group = "catalog" if catalog and (profile == "slow" or rng.random() < 0.8) else "health"
            client_count = 32 if profile == "flash" else 16
            client = f"fw-{run_id}-{1 + index % client_count}"
        tasks.append(asyncio.create_task(send(group, str(uuid4()), client, profile)))
        if index + 1 < count:
            await asyncio.sleep(1 / rate)
    return [result for result in await asyncio.gather(*tasks) if result is not None]


def expected_live_status(row):
    if row["route_group"] == "login":
        return row["status"] in {401, 403, 429}
    if row["profile"] == "scrape" and row["route_group"] == "catalog":
        return row["status"] in {200, 403, 429}
    return row["status"] == 200


@contextmanager
def temporary_fault(session, workload, outputs, delay_ms):
    from infrastructure.app_config import read, update

    if outputs["AppMode"] != "demo":
        raise ValueError("Live slow-catalog smoke requires the integrated demo application.")
    table = session.resource("dynamodb").Table(outputs["ConfigTableName"])
    original = read(table, workload.workload_id)
    if not original:
        raise ValueError("Run seed-config before the slow-catalog smoke.")
    applied = update(table, workload.workload_id, int(original["version"]), delay_ms, False)
    try:
        yield
    finally:
        update(table, workload.workload_id, int(applied["version"]),
               int(original["fault_delay_ms"]), original["degraded_mode"])


def offline_requests(args, workload: Workload) -> tuple[list[dict], list[dict]]:
    rng = random.Random(args.seed)
    events, truth = [], []
    fixture_clients = [f"fixture-{rng.getrandbits(64):016x}" for _ in range(26)]
    start = datetime.now(timezone.utc).replace(second=0, microsecond=0) - timedelta(minutes=1)
    for index in range(args.requests):
        scenario = args.profile_name
        if scenario == "mixed":
            scenario = ("normal", "flood", "scrape")[index % 3]
        flood = scenario == "flood"
        synthetic_abuse = scenario in {"flood", "scrape"}
        group = "login" if flood else "catalog" if scenario != "normal" else rng.choice(("catalog", "health"))
        client = rng.randrange(2 if synthetic_abuse else 24 if scenario == "flash" else 6)
        dependency = rng.randrange(350, 600) if scenario == "slow" else rng.randrange(8, 25)
        request_id = str(UUID(int=rng.getrandbits(128), version=4))
        stamp = start + timedelta(seconds=index / args.requests * (12 if scenario == "flash" else 55))
        events.append({
            "event_type": "request", "schema_version": 1, "workload_id": workload.workload_id,
            "request_id": request_id, "timestamp": stamp.isoformat(), "route_group": group,
            "method": "POST" if flood else "GET", "status": 401 if flood else 200,
            "latency_ms": dependency + rng.randrange(2, 12),
            "dependency_latency_ms": dependency if group == "catalog" else None,
            "dependency_error": False,
            "client_id": fixture_clients[24 + client if synthetic_abuse else client],
            "login_success": False if flood else None, "cart_added": False,
            "checkout_completed": False, "degraded_mode": False, "cache_age_seconds": None,
        })
        # Ground truth lives in a different file and is only joined by an evaluator.
        truth.append({"request_id": request_id, "truth": "synthetic_abuse" if synthetic_abuse else "genuine"})
    return events, truth


def write_jsonl(path: Path, rows: list[dict]):
    with path.open("x", encoding="utf-8") as dest:
        for row in rows:
            dest.write(json.dumps(row) + "\n")


def main():
    parser = argparse.ArgumentParser(description="Run capped demo smoke requests or generate offline scenario fixtures.")
    parser.add_argument("profile_name", choices=PROFILES)
    parser.add_argument("--profile", default=PROFILE, help="AWS profile for the owned demo stack")
    parser.add_argument("--live", action="store_true")
    parser.add_argument("--requests", type=int, default=12)
    parser.add_argument("--rps", type=int)
    parser.add_argument("--seed", type=int, default=7)
    parser.add_argument("--fault-ms", type=int, default=350)
    args = parser.parse_args()
    workload = Workload.load()
    args.rps = args.rps if args.rps is not None else (4 if args.profile_name == "flash" else 2)
    if not 1 <= args.requests <= min(workload.max_live_requests, 100) or not 1 <= args.rps <= min(workload.max_live_rps, 4):
        parser.error("Use 1–100 requests and 1–4 requests per second.")
    if not 1 <= args.fault_ms <= 1500:
        parser.error("Use a fault delay of 1–1500 ms.")
    if args.live and args.profile_name not in HTTP_PROFILES:
        parser.error("This scenario is available as an offline telemetry fixture.")
    dest = Path(".local") / "simulations" / f"{args.profile_name}-{uuid4().hex[:10]}"
    dest.mkdir(parents=True)

    if args.live:
        from infrastructure.aws_session import Deployment, session_for

        session = session_for(args.profile)
        outputs = Deployment.load(session, workload).outputs
        if args.profile_name == "slow":
            with temporary_fault(session, workload, outputs, args.fault_ms):
                rows = asyncio.run(live_requests(args, workload, outputs))
        else:
            rows = asyncio.run(live_requests(args, workload, outputs))
        write_jsonl(dest / "results.jsonl", rows)
        write_jsonl(dest / "truth.jsonl", [{"request_id": row["response_request_id"] or row["request_id"],
                                          "truth": "genuine"} for row in rows])
        print(json.dumps({"mode": "live", "app_mode": outputs["AppMode"], "results": str(dest),
                          "statuses": dict(Counter(str(row["status"]) for row in rows))}))
        if any(row["status"] != 200 for row in rows):
            raise SystemExit(1)
    else:
        rows, truth = offline_requests(args, workload)
        write_jsonl(dest / "events.jsonl", rows)
        write_jsonl(dest / "truth.jsonl", truth)
        print(json.dumps({"mode": "offline fixture", "records": len(rows), "results": str(dest)}))


if __name__ == "__main__":
    main()
