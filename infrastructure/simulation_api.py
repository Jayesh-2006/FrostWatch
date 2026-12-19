"""Shared, bounded simulator runs on the registered workload."""
import asyncio
from collections import Counter
from datetime import datetime, timezone
import json
import os
from time import time
from types import SimpleNamespace
from uuid import uuid4

import boto3
from botocore.exceptions import ClientError
from botocore.config import Config

from frostwatch.workload import Workload
from infrastructure.operator_journal import DynamoJournal
from simulator.run import expected_live_status, live_requests, offline_requests


LIMITS = {"normal": (60, 2), "flash": (100, 4), "slow": (40, 2),
          "flood": (100, 4), "scrape": (100, 4), "mixed": (100, 4)}
ACTIVE = {"QUEUED", "RUNNING", "STOPPING", "NEEDS_REVIEW"}
FAULT_DELAY = 350
AWS_CALLS = Config(connect_timeout=3, read_timeout=5, retries={"total_max_attempts": 2})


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
                "completed_requests": 0, "statuses": {}, "fault_restored": False if fault else None,
                "error": None, "deadline": int(time()) + 180}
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
        if type(settings) is not dict or set(settings) != {"scenario", "mode", "requests", "rps"}:
            raise ValueError()
        scenario, mode = settings["scenario"], settings["mode"]
        count, rate = settings["requests"], settings["rps"]
        if type(scenario) is not str or scenario not in LIMITS or mode not in ("live", "offline"):
            raise ValueError()
        maximum, max_rate = LIMITS[scenario]
        if type(count) is not int or type(rate) is not int or not 1 <= count <= min(maximum, workload.max_live_requests) or not 1 <= rate <= min(max_rate, workload.max_live_rps):
            raise ValueError()
    except (ValueError, TypeError) as exc:
        raise SimulationError(400, "invalid_simulation") from exc
    if mode == "live" and scenario == "slow" and (not fault_enabled or live_apply):
        raise SimulationError(403, "fault_disabled")
    return settings


def request(event, workload, journal, runs, actor, live_apply, fault_enabled):
    params = event.get("pathParameters") or {}
    if params.get("workloadId") != workload.workload_id:
        raise SimulationError(404, "unknown_workload")
    method = event["httpMethod"]
    run_id = params.get("simulationId")
    if method == "POST" and run_id is None:
        settings = validate(event, workload, fault_enabled, live_apply)
        if journal.paused() and settings["mode"] == "live":
            raise SimulationError(409, "workload_paused")
        return 202, {"simulation": public(runs.start(settings, actor))}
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
            fields = {"fault_restored": True} if status == "STOPPED" and current["fault_restored"] is False else {}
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
    if run["status"] != "QUEUED":
        if run["status"] == "NEEDS_REVIEW" or int(run["deadline"]) > time():
            return
        restored = fault_config(config, workload, run, False) if fault else None
        runs.change(run, "FAILED" if restored is not False else "NEEDS_REVIEW",
                    error="worker_timeout", fault_restored=restored)
        return
    if int(run["deadline"]) < time():
        runs.change(run, "FAILED", error="queue_expired", fault_restored=True if fault else None)
        return
    run = runs.change(run, "RUNNING", deadline=int(time()) + 360)
    if not run:
        return

    def stopped():
        current = runs.get()
        return (not current or current["simulation_id"] != run["simulation_id"] or current["status"] != "RUNNING"
                or (run["mode"] == "live" and journal.paused()))

    completed, statuses, failure, restored = 0, Counter(), None, None

    def progress(row):
        nonlocal completed
        completed += 1
        statuses[str(row["status"])] += 1
        if completed % 5 == 0:
            runs.change(run, "RUNNING", completed_requests=completed, statuses=dict(statuses))

    try:
        args = SimpleNamespace(profile_name=run["scenario"], requests=int(run["requests"]), rps=int(run["rps"]), seed=7)
        if run["mode"] == "offline":
            events, _ = offline_requests(args, workload)
            completed = len(events)
        elif not stopped():
            if fault:
                if (os.environ.get("SIMULATION_FAULT_ENABLED") != "true" or os.environ["LIVE_APPLY"] == "true"
                        or os.environ["WORKLOAD_APP_MODE"] != "demo"):
                    raise ValueError("fault_disabled")
                if not fault_config(config, workload, run, True):
                    raise ValueError("fault_conflict")
            rows = asyncio.run(live_requests(args, workload, {"BaseUrl": os.environ["WORKLOAD_URL"], "AppMode": os.environ["WORKLOAD_APP_MODE"]},
                                             stopped=stopped, on_result=progress))
            if any(not expected_live_status(row) for row in rows):
                failure = "http_request_failed"
    except Exception:
        failure = "simulation_failed"
    finally:
        if fault:
            restored = fault_config(config, workload, run, False)
        for _ in range(3):
            current = runs.get()
            if not current or current["simulation_id"] != run["simulation_id"] or current["status"] not in {"RUNNING", "STOPPING"}:
                break
            terminal = "NEEDS_REVIEW" if restored is False else "FAILED" if failure else "STOPPED" if current["status"] == "STOPPING" or completed < int(run["requests"]) else "COMPLETED"
            if runs.change(current, terminal, completed_requests=completed, statuses=dict(statuses),
                           fault_restored=restored, error="fault_restoration_failed" if restored is False else failure):
                break
