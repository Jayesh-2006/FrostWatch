"""Shared, bounded simulator runs on the registered workload."""
from datetime import datetime, timezone
import json
import os
from math import ceil
from time import time
from types import SimpleNamespace
from uuid import uuid4

import boto3
from botocore.exceptions import BotoCoreError, ClientError
from botocore.config import Config

from frostwatch.workload import Workload
from infrastructure.operator_journal import DynamoJournal
from simulator.run import offline_requests
from simulator.traffic import DEFAULT_DURATION, INTENSITIES, MAX_DURATION, SCENARIOS, run_traffic


LEGACY_LIMITS = {"normal": (60, 2), "flash": (100, 4), "slow": (40, 2),
          "flood": (100, 4), "scrape": (100, 4), "mixed": (100, 4)}
ACTIVE = {"QUEUED", "RUNNING", "STOPPING", "NEEDS_REVIEW"}
FAULT_DELAY = 350
START_DEADLINE_SECONDS = 60
WORKER_TIMEOUT_SECONDS = 420
AWS_CALLS = Config(connect_timeout=3, read_timeout=5, retries={"total_max_attempts": 2})
DISPATCH_CALLS = Config(connect_timeout=2, read_timeout=3, retries={"total_max_attempts": 1})


class SimulationError(Exception):
    def __init__(self, status, code):
        self.status, self.code = status, code


def now():
    return datetime.now(timezone.utc).isoformat()


def conditional(error):
    return error.response["Error"]["Code"] == "ConditionalCheckFailedException"


class Runs:
    def __init__(self, table, workload):
        self.table = table
        self.key = {"workload_id": workload.workload_id, "record_key": "simulation"}

    def get(self):
        return self.table.get_item(Key=self.key, ConsistentRead=True).get("Item")

    def start(self, settings, actor):
        stamp = now()
        fault = settings["scenario"] == "slow" and settings["mode"] == "live"
        item = {**self.key, **settings, "simulation_id": str(uuid4()), "status": "QUEUED",
                "requested_by": actor, "created_at": stamp, "updated_at": stamp,
                "attempted_requests": 0, "completed_requests": 0, "failed_requests": 0, "statuses": {},
                "elapsed_seconds": 0, "elapsed_ms": 0, "started_at": None, "stop_reason": None,
                "fault_restored": False if fault else None, "error": None,
                "deadline": int(time()) + START_DEADLINE_SECONDS}
        try:
            self.table.put_item(Item=item, ConditionExpression="attribute_not_exists(record_key) OR NOT (#s IN (:q,:r,:s,:n))",
                                ExpressionAttributeNames={"#s": "status"}, ExpressionAttributeValues={
                                    ":q": "QUEUED", ":r": "RUNNING", ":s": "STOPPING", ":n": "NEEDS_REVIEW"})
        except ClientError as exc:
            if conditional(exc):
                raise SimulationError(409, "simulation_active") from exc
            raise
        return item

    def change(self, run, status, **fields):
        fields.update(status=status, updated_at=now())
        names = {f"#f{i}": field for i, field in enumerate(fields)}
        values = {f":v{i}": value for i, value in enumerate(fields.values())}
        values.update({":id": run["simulation_id"], ":old": run["status"]})
        names["#status"] = "status"
        try:
            updated = self.table.update_item(Key=self.key, ConditionExpression="simulation_id = :id AND #status = :old",
                UpdateExpression="SET " + ", ".join(f"#f{i} = :v{i}" for i in range(len(fields))),
                ExpressionAttributeNames=names, ExpressionAttributeValues=values, ReturnValues="UPDATED_NEW")["Attributes"]
            return {**run, **updated}
        except ClientError as exc:
            if conditional(exc):
                return None
            raise


def public(run):
    if run is None:
        return None
    fields = ("simulation_id", "scenario", "mode", "requests", "rps", "status", "created_at", "updated_at",
              "requested_by", "completed_requests", "statuses", "fault_restored", "error")
    result = {field: run[field] for field in fields}
    for field in ("requests", "rps", "completed_requests"):
        result[field] = int(result[field])
    result["statuses"] = {code: int(count) for code, count in result["statuses"].items()}
    result.update(intensity=run.get("intensity", "custom"),
                  duration_seconds=int(run.get("duration_seconds", ceil(result["requests"] / result["rps"]))),
                  concurrency=int(run.get("concurrency", 4)),
                  started_at=run.get("started_at"), stop_reason=run.get("stop_reason"),
                  attempted_requests=int(run.get("attempted_requests", result["completed_requests"])),
                  failed_requests=int(run["failed_requests"]) if "failed_requests" in run else None,
                  elapsed_seconds=int(run.get("elapsed_seconds", 0)))
    elapsed = int(run["elapsed_ms"]) / 1000 if "elapsed_ms" in run else result["elapsed_seconds"]
    result["elapsed_seconds"] = elapsed
    result["achieved_rps"] = round(result["completed_requests"] / elapsed, 2) if elapsed else 0.0
    result["error_rate"] = (round(result["failed_requests"] / result["completed_requests"], 4)
                            if result["completed_requests"] and result["failed_requests"] is not None
                            else None if result["failed_requests"] is None else 0.0)
    return result


def validate(event, workload, fault_enabled, live_apply):
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError("duplicate field")
        return result

    body = event.get("body")
    if type(body) is not str or len(body) > 512 or event.get("isBase64Encoded"):
        raise SimulationError(400, "invalid_simulation")
    try:
        settings = json.loads(body, object_pairs_hook=unique)
        if type(settings) is not dict:
            raise ValueError()
        scenario, mode = settings.get("scenario"), settings.get("mode")
        if type(scenario) is not str or scenario not in SCENARIOS or mode not in ("live", "offline"):
            raise ValueError()
        if set(settings) == {"scenario", "mode", "requests", "rps"}:
            if scenario not in LEGACY_LIMITS:
                raise ValueError()
            count, rate = settings["requests"], settings["rps"]
            maximum, max_rate = LEGACY_LIMITS[scenario]
            if (type(count) is not int or type(rate) is not int
                    or not 1 <= count <= min(maximum, workload.max_live_requests)
                    or not 1 <= rate <= min(max_rate, workload.max_live_rps)):
                raise ValueError()
            settings.update(intensity="custom", duration_seconds=min(MAX_DURATION, ceil(count / rate) + 15),
                            concurrency=4)
        elif {"scenario", "mode", "intensity"} <= set(settings) <= {"scenario", "mode", "intensity", "duration_seconds"}:
            intensity = settings["intensity"]
            duration = settings.get("duration_seconds", DEFAULT_DURATION)
            if (type(intensity) is not str or intensity not in INTENSITIES or mode != "live"
                    or type(duration) is not int or not 30 <= duration <= MAX_DURATION):
                raise ValueError()
            rate, concurrency = INTENSITIES[intensity]
            if rate > workload.max_live_rps or rate * duration > workload.max_live_requests:
                raise ValueError()
            settings.update(requests=rate * duration, rps=rate, duration_seconds=duration, concurrency=concurrency)
        else:
            raise ValueError()
    except (ValueError, TypeError) as exc:
        raise SimulationError(400, "invalid_simulation") from exc
    if mode == "live" and scenario == "slow" and (not fault_enabled or live_apply):
        raise SimulationError(403, "fault_disabled")
    return settings


def dispatch(run):
    response = boto3.client("lambda", config=DISPATCH_CALLS).invoke(
        FunctionName=os.environ["SIMULATOR_NAME"], InvocationType="Event",
        Payload=json.dumps({"simulation_id": run["simulation_id"]}).encode())
    if response.get("StatusCode") != 202:
        raise ValueError("simulation_dispatch_failed")


def request(event, workload, journal, runs, actor, live_apply, fault_enabled, *, launch=dispatch):
    params = event.get("pathParameters") or {}
    if params.get("workloadId") != workload.workload_id:
        raise SimulationError(404, "unknown_workload")
    method = event["httpMethod"]
    run_id = params.get("simulationId")
    if method == "POST" and run_id is None:
        settings = validate(event, workload, fault_enabled, live_apply)
        if journal.paused() and settings["mode"] == "live":
            raise SimulationError(409, "workload_paused")
        run = runs.start(settings, actor)
        try:
            launch(run)
        except (BotoCoreError, ClientError, ValueError):
            # An ambiguous invocation may already have claimed the run. Only
            # fail an unclaimed reservation; the worker checks its exact ID.
            failed = runs.change(run, "FAILED", error="dispatch_failed", stop_reason="dispatch_failed",
                                 fault_restored=True if run["fault_restored"] is False else None)
            if failed:
                raise SimulationError(503, "simulation_dispatch_failed")
        current = runs.get()
        return 202, {"simulation": public(current if current and current["simulation_id"] == run["simulation_id"] else run)}
    current = runs.get()
    if run_id and (not current or current["simulation_id"] != run_id):
        raise SimulationError(404, "unknown_simulation")
    if method == "GET":
        return 200, {"simulation": public(current)}
    if method == "POST" and run_id:
        body = event.get("body")
        try:
            valid_body = body in (None, "") or (type(body) is str and len(body) <= 512 and json.loads(body) == {})
        except ValueError:
            valid_body = False
        if not valid_body or event.get("isBase64Encoded"):
            raise SimulationError(400, "invalid_body")
        for _ in range(3):
            if current["simulation_id"] != run_id:
                raise SimulationError(404, "unknown_simulation")
            if current["status"] not in {"QUEUED", "RUNNING"}:
                break
            status = "STOPPED" if current["status"] == "QUEUED" else "STOPPING"
            fields = {"stop_reason": "operator_stop"}
            if status == "STOPPED" and current["fault_restored"] is False:
                fields["fault_restored"] = True
            changed = runs.change(current, status, **fields)
            if changed:
                current = changed
                break
            current = runs.get()
        return 202, {"simulation": public(current)}
    raise SimulationError(404, "unknown_route")


def fault_config(table, workload, run, enable):
    key = {"workload_id": workload.workload_id}
    current = table.get_item(Key=key, ConsistentRead=True).get("Item", {})
    owner = run["simulation_id"]
    if not enable and current.get("simulation_owner") != owner:
        return current.get("fault_delay_ms") == 0 and "simulation_owner" not in current
    if enable and (current.get("fault_delay_ms") != 0 or current.get("degraded_mode") is not False or "simulation_owner" in current):
        return False
    expected = 0 if enable else FAULT_DELAY
    condition = "#v = :version AND fault_delay_ms = :expected AND attribute_not_exists(frostwatch_owner) AND degraded_mode = :false"
    condition += " AND attribute_not_exists(simulation_owner)" if enable else " AND simulation_owner = :owner"
    update = "SET #v = :next, fault_delay_ms = :delay, updated_at = :now"
    update += ", simulation_owner = :owner" if enable else " REMOVE simulation_owner"
    try:
        table.update_item(Key=key, ConditionExpression=condition, UpdateExpression=update,
            ExpressionAttributeNames={"#v": "version"}, ExpressionAttributeValues={
                ":version": current["version"], ":next": current["version"] + 1,
                ":expected": expected, ":delay": FAULT_DELAY if enable else 0,
                ":false": False, ":owner": owner, ":now": now()})
        observed = table.get_item(Key=key, ConsistentRead=True).get("Item", {})
        if enable:
            return observed.get("simulation_owner") == owner and observed.get("fault_delay_ms") == FAULT_DELAY
        return "simulation_owner" not in observed and observed.get("fault_delay_ms") == 0
    except ClientError as exc:
        if conditional(exc):
            return False
        raise


def worker(event, context):
    workload = Workload.load()
    dynamo = boto3.resource("dynamodb", config=AWS_CALLS)
    runs = Runs(dynamo.Table(os.environ["JOURNAL_TABLE"]), workload)
    config = dynamo.Table(os.environ["CONFIG_TABLE"])
    journal = DynamoJournal(boto3.client("dynamodb", config=AWS_CALLS), os.environ["JOURNAL_TABLE"], workload.workload_id)
    run = runs.get()
    if not run or run["status"] not in ACTIVE:
        return
    fault = run["fault_restored"] is False
    requested_id = event.get("simulation_id")
    if requested_id is None:
        # Scheduled invocation is recovery only. Never start traffic here.
        if run["status"] == "NEEDS_REVIEW" or int(run["deadline"]) > time():
            return
        if run["status"] == "QUEUED":
            runs.change(run, "FAILED", error="dispatch_expired", stop_reason="dispatch_expired",
                        fault_restored=True if fault else None)
            return
        try:
            restored = fault_config(config, workload, run, False) if fault else None
        except (BotoCoreError, ClientError, ValueError):
            restored = False
        runs.change(run, "FAILED" if restored is not False else "NEEDS_REVIEW",
                    error="worker_timeout", stop_reason="worker_timeout", fault_restored=restored)
        return
    if run["simulation_id"] != requested_id or run["status"] != "QUEUED" or int(run["deadline"]) <= time():
        return
    run = runs.change(run, "RUNNING", deadline=int(time()) + WORKER_TIMEOUT_SECONDS, started_at=now())
    if not run:
        return

    def stopped():
        current = runs.get()
        if not current or current["simulation_id"] != run["simulation_id"] or current["status"] != "RUNNING":
            return "operator_stop"
        if run["mode"] == "live" and journal.paused():
            return "workload_paused"
        if context.get_remaining_time_in_millis() < 20000:
            return "worker_deadline"
        return None

    progress = {"attempted_requests": 0, "completed_requests": 0, "failed_requests": 0,
                "statuses": {}, "elapsed_seconds": 0, "elapsed_ms": 0}
    failure = reason = None
    restored = None

    def report(fields):
        progress.update(fields)
        runs.change(run, "RUNNING", **progress)

    try:
        reason = stopped()
        if not reason and run["mode"] == "offline":
            args = SimpleNamespace(profile_name=run["scenario"], requests=int(run["requests"]), seed=7)
            events, _ = offline_requests(args, workload)
            progress.update(attempted_requests=len(events), completed_requests=len(events))
            reason = "request_limit"
        elif not reason:
            if os.environ["WORKLOAD_APP_MODE"] != "demo":
                raise ValueError("registered_demo_required")
            if fault:
                if (os.environ.get("SIMULATION_FAULT_ENABLED") != "true" or os.environ["LIVE_APPLY"] == "true"):
                    raise ValueError("fault_disabled")
                if not fault_config(config, workload, run, True):
                    raise ValueError("fault_conflict")
            progress, reason = run_traffic(os.environ["WORKLOAD_URL"], workload, run, stopped=stopped,
                                           on_progress=report)
            if (reason in {"request_limit", "duration_elapsed"} and progress["failed_requests"]
                    and (run.get("intensity") == "custom" or progress["failed_requests"] == progress["completed_requests"])):
                failure = "http_request_failed"
    except Exception:
        failure = "simulation_failed"
    finally:
        if fault:
            try:
                restored = fault_config(config, workload, run, False)
            except (BotoCoreError, ClientError, ValueError):
                restored = False
        for _ in range(3):
            current = runs.get()
            if not current or current["simulation_id"] != run["simulation_id"] or current["status"] not in {"RUNNING", "STOPPING"}:
                break
            if current["status"] == "STOPPING":
                reason = "operator_stop"
            if restored is False:
                terminal, failure, reason = "NEEDS_REVIEW", "fault_restoration_failed", "fault_restoration_failed"
            elif failure:
                terminal, reason = "FAILED", failure
            elif reason in {"operator_stop", "workload_paused", "worker_deadline"}:
                terminal = "STOPPED"
            else:
                terminal = "COMPLETED"
            if runs.change(current, terminal, **progress, fault_restored=restored, error=failure,
                           stop_reason=reason):
                break
