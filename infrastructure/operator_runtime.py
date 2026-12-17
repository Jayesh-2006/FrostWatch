"""Scheduled collection and the Step Functions responder worker."""
from datetime import datetime, timedelta, timezone
from contextlib import closing
import json
import logging
import os
import sqlite3
from uuid import UUID

import boto3
from botocore.exceptions import BotoCoreError, ClientError

from frostwatch.aws_telemetry import CloudWatchEvidence, persist
from frostwatch.intelligence import COOLDOWN_MINUTES, investigate
from frostwatch.policy import canonical
from frostwatch.response import Response
from frostwatch.telemetry import Window
from frostwatch.verification import PROPAGATION
from frostwatch.watcher import BASELINE_MINUTES, baseline_ready, detect, evidence_blocks
from frostwatch.workload import Workload
from infrastructure.mitigation_targets import AWS_CALLS, CachedReads, RegionalRateLimit
from infrastructure.operator_journal import Conflict, DynamoJournal, WEEK
from infrastructure.settings import STAGE
from infrastructure.workload_probes import cache_probe, shopper_probes


LOG = logging.getLogger(__name__)


class WorkerBusy(RuntimeError):
    pass


def clock():
    return datetime.now(timezone.utc)


class Runtime:
    def __init__(self):
        self.workload = workload = Workload.load()
        self.session = boto3.Session(region_name=workload.aws_region)
        self.journal = DynamoJournal(self.client("dynamodb"), os.environ["JOURNAL_TABLE"], workload.workload_id)
        self.acl = os.environ["WORKLOAD_ACL"]
        self.evidence = CloudWatchEvidence(self.client("logs"), os.environ["APP_LOG_GROUP"],
                                           os.environ["WAF_LOG_GROUP"], self.acl, STAGE,
                                           os.environ["WORKLOAD_API_ID"])
        table = self.session.resource("dynamodb", config=AWS_CALLS).Table(os.environ["CONFIG_TABLE"])
        self.targets = {
            "waf_rate_limit": RegionalRateLimit(self.client("wafv2"), workload, self.acl, os.environ["WORKLOAD_STAGE"]),
            "enable_cached_reads": CachedReads(table, workload, self.acl, os.environ["DEPLOYMENT_ID"]),
        }
        self.live = os.environ.get("LIVE_APPLY") == "true"
        self.response = Response(self.journal, workload, self.targets, self.journal.paused,
                                 allow_live=self.live, prepare_live=True)

    def client(self, service):
        return self.session.client(service, config=AWS_CALLS)

    def model_available(self, now):
        """Reserve at most six two-call investigations each UTC day."""
        if os.environ.get("BEDROCK_ENABLED") != "true":
            return False
        key = "model#" + now.date().isoformat()
        try:
            self.journal.client.update_item(
                TableName=self.journal.table, Key=self.journal.encode(self.journal.fields(key)),
                ConditionExpression="attribute_not_exists(investigations) OR investigations < :limit",
                UpdateExpression="SET expires_at = :expiry ADD investigations :one",
                ExpressionAttributeValues=self.journal.encode({
                    ":limit": 6, ":one": 1, ":expiry": int(now.timestamp()) + 172800,
                }),
            )
        except ClientError as exc:
            if exc.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise
            return False
        return True

    def investigate(self, event):
        now = clock()
        scheduled = datetime.fromisoformat(event["time"].replace("Z", "+00:00"))
        if not timedelta(seconds=-5) <= now - scheduled <= timedelta(seconds=80):
            return "stale_schedule"
        end = scheduled.replace(second=0, microsecond=0) - timedelta(minutes=1)
        window = Window(end - timedelta(minutes=BASELINE_MINUTES + 1), end)
        evidence = self.evidence.query(window, self.workload, replay_keys=True)
        try:
            written = persist(self.journal.client, os.environ["TELEMETRY_TABLE"], self.workload, evidence)
        except ValueError:
            written = 0
        self.journal.set("telemetry", {"document": canonical({
            "window": {"start": window.start.isoformat(), "end": end.isoformat()},
            "summary": evidence.summary, "minutes": evidence.minutes, "records_written": written,
        })})
        if not baseline_ready(evidence):
            return "insufficient_evidence"
        if not detect(evidence_blocks(evidence.minutes))[0]:
            return "normal"
        # Persist the claim before model invocation. A timed-out invocation
        # costs a single reservation, including when the scheduler redelivers.
        cutoff = (end - timedelta(minutes=COOLDOWN_MINUTES)).isoformat()
        try:
            self.journal.write([self.journal.put("latest_investigation", {"window_end": end.isoformat()},
                                                "attribute_not_exists(window_end) OR window_end <= :cutoff",
                                                {":cutoff": cutoff})])
        except Conflict:
            return "cooldown"
        reasoner = None
        if self.model_available(now):
            from frostwatch.bedrock_analyst import BedrockAnalyst
            reasoner = BedrockAnalyst(self.session)
        with closing(sqlite3.connect(":memory:")) as analysis_cache:
            result = investigate(self.workload, evidence, window, analysis_cache, reasoner,
                                 lambda: cache_probe(self.client("lambda"), os.environ["APP_ARN"], self.workload))
        incident = result["incident"]
        incident["audit_events"] = [{"timestamp": incident["opened_at"], "state": incident["state"],
                                     "actor": "frostwatch", "message": "Scheduled investigation recorded."}]
        supported = {item["action_id"] for item in incident["sandbox_results"] if item["status"] == "supported"}
        proposal = next((entry for entry in incident["proposed_actions"] if entry["action_id"] in supported), None)
        if not proposal:
            self.journal.observe(incident)
            return incident["state"]
        before = self.evidence.measure(Window(end - timedelta(minutes=1), end), self.workload,
                                       scope=proposal["route_group"],
                                       target_binding=self.targets[proposal["type"]].binding)
        return self.response.prepare(incident, proposal["action_id"], before)["state"]

    def advance(self, incident_id):
        record = self.journal.load(incident_id)
        incident = record["incident"]
        if incident["state"] == "PENDING_APPROVAL":
            # Leave room for a full post-propagation minute and its log delivery
            # inside the existing verification deadline.
            if not 25 <= clock().second <= 45:
                return self.response.tick(incident_id)
            return self.response.apply(incident_id)
        if incident["state"] != "VERIFYING":
            return self.response.tick(incident_id)
        earliest = datetime.fromisoformat(record["applied_at"]) + PROPAGATION
        minute = earliest.replace(second=0, microsecond=0)
        if minute < earliest:
            minute += timedelta(minutes=1)
        end = minute + timedelta(minutes=1)
        now = clock()
        key = "probes#" + incident_id
        probe = self.journal.read(key)
        if not probe and minute <= now <= end - timedelta(seconds=12):
            # Record the reservation first so a bounded probe batch cannot repeat.
            self.journal.create(key, {"expires_at": int(now.timestamp()) + WEEK})
            counts = shopper_probes(os.environ["WORKLOAD_URL"], self.workload)
            if clock() < end:
                self.journal.set(key, {**counts, "expires_at": int(now.timestamp()) + WEEK})
        after = None
        if now >= end + timedelta(minutes=1) and probe.get("shopper_probes"):
            try:
                after = self.evidence.measure(Window(minute, end), self.workload,
                                              **self.response.measurement_inputs(incident_id),
                                              shopper_probes=int(probe["shopper_probes"]),
                                              successful_shopper_probes=int(probe["successful_shopper_probes"]))
            except (BotoCoreError, ClientError):
                LOG.warning("Post-apply evidence temporarily unavailable")
        return self.response.tick(incident_id, after)

    def schedule(self):
        for incident_id in self.journal.active_incidents():
            record = self.journal.load(incident_id)
            if record["incident"]["state"] == "VERIFYING":
                self.advance(incident_id)
            else:
                self.response.tick(incident_id)

        # Workflow names deduplicate scheduled starts. Only the responder
        # stores or releases callback tokens, using persisted decision state.
        workflow = self.client("stepfunctions")
        for listed in self.journal.recent(limit=3):
            if "approval" not in listed:
                continue
            incident_id = listed["incident_id"]
            incident = self.response.get(incident_id)
            if incident["state"] == "PENDING_APPROVAL" and clock() >= datetime.fromisoformat(
                    incident["approval"]["expires_at"]):
                incident = self.response.tick(incident_id)
            token_key = "callback#" + incident_id
            token = self.journal.read(token_key).get("token")
            status = incident["approval"]["status"]
            if token and status != "pending":
                try:
                    workflow.send_task_success(taskToken=token, output=json.dumps({"decision": status}))
                except ClientError as exc:
                    if exc.response["Error"]["Code"] not in {"TaskDoesNotExist", "TaskTimedOut", "InvalidToken"}:
                        raise
                self.journal.set(token_key, {"expires_at": int(clock().timestamp()) + 3600})
            elif not token and incident["state"] == "PENDING_APPROVAL":
                try:
                    workflow.start_execution(stateMachineArn=os.environ["WORKFLOW_ARN"], name=incident_id,
                                             input=json.dumps({"incident_id": incident_id}))
                except ClientError as exc:
                    if exc.response["Error"]["Code"] != "ExecutionAlreadyExists":
                        raise

    def workflow_step(self, event):
        incident_id = str(UUID(event["incident_id"]))
        operation = event["operation"]
        if operation == "await":
            incident = self.response.get(incident_id)
            if incident["state"] == "PENDING_APPROVAL":
                self.journal.set("callback#" + incident_id,
                                 {"token": event["token"], "expires_at": int(clock().timestamp()) + 900})
            return {}
        if operation == "expire":
            return {"state": self.response.tick(incident_id)["state"]}
        if operation == "advance":
            return {"state": self.advance(incident_id)["state"]}
        raise ValueError("unknown_workflow_operation")


def watcher(event, context):
    runtime = Runtime()
    with runtime.journal.lease("watcher", 100) as acquired:
        return {"decision": runtime.investigate(event) if acquired else "worker_busy"}


def responder(event, context):
    runtime = Runtime()
    scheduled = event.get("source") == "aws.events"
    with runtime.journal.lease("responder", 70) as acquired:
        if not acquired:
            if scheduled:
                return {"ok": False}
            raise WorkerBusy("Responder is handling another lifecycle step.")
        if scheduled:
            runtime.schedule()
            return {"ok": True}
        return runtime.workflow_step(event)
