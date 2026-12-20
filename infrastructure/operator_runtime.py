"""Scheduled collection and the Step Functions responder worker."""
from datetime import datetime, timedelta, timezone
import json
import logging
import os
from time import monotonic
from uuid import UUID

import boto3
from botocore.exceptions import BotoCoreError, ClientError

from frostwatch.aws_telemetry import CloudWatchEvidence, persist
from frostwatch.intelligence import build_incident
from frostwatch.policy import canonical
from frostwatch.response import Response
from frostwatch.telemetry import Window
from frostwatch.verification import PROPAGATION
from frostwatch.watcher import (Assessment, assess_window, detect, evidence_blocks,
                                incident_id_for, latest_observation, observation_profile, same_episode)
from frostwatch.workload import Workload
from infrastructure.live_telemetry import INGESTION_BUFFER_SECONDS
from infrastructure.mitigation_targets import AWS_CALLS, CachedReads, RegionalRateLimit, _json_rule
from infrastructure.operator_journal import Conflict, DynamoJournal, WEEK
from infrastructure.settings import STAGE
from infrastructure.workload_probes import cache_probe, shopper_probes


LOG = logging.getLogger(__name__)
DAILY_MODEL_CALL_LIMIT = 100
WATCH_INTERVAL_SECONDS = 15
EVIDENCE_SETTLE_SECONDS = 60
RESPONSE_TIME_MARGIN = 25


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
        return os.environ.get("BEDROCK_ENABLED") == "true"

    def reserve_model_call(self):
        """Atomically charge one attempted model call before inference."""
        now = clock()
        key = "model#" + now.date().isoformat()
        previous = self.journal.read(key)
        # Historical records reserved two calls per investigation. Keep those
        # reservations charged on the transition day, even if a call failed.
        legacy_raw, calls_raw = previous.get("investigations", 0), previous.get("model_calls", 0)
        legacy, calls = int(legacy_raw), int(calls_raw)
        if (isinstance(legacy_raw, bool) or isinstance(calls_raw, bool)
                or legacy != legacy_raw or calls != calls_raw
                or legacy < 0 or calls < 0 or 2 * legacy + calls >= DAILY_MODEL_CALL_LIMIT):
            return False
        conditions, values = [], {}
        for field in ("investigations", "model_calls"):
            if field in previous:
                conditions.append(f"{field} = :{field}")
                values[f":{field}"] = previous[field]
            else:
                conditions.append(f"attribute_not_exists({field})")
        try:
            self.journal.write([self.journal.put(key, {
                "investigations": legacy, "model_calls": calls + 1, "expires_at": int(now.timestamp()) + 172800,
            }, " AND ".join(conditions), values)])
        except Conflict:
            return False
        return True

    def refresh_rule_inventory(self):
        try:
            acl, _ = self.targets["waf_rate_limit"]._read()
            now = clock().isoformat()
            inventory = []
            for rule in acl.get("Rules", []):
                ownership = json.loads(self.journal.read("waf-rule#" + rule["Name"]).get("document", "{}"))
                dynamic = bool(ownership and _json_rule(rule) == ownership.get("rule"))
                if ownership and not dynamic:
                    # A drifted rule cannot be attributed to a valid owned snapshot.
                    continue
                entry = {"rule_id": rule["Name"], "owner": "frostwatch_dynamic" if dynamic else "admin_permanent",
                         "action": next(iter(rule.get("Action", {})), "unknown").upper(), "active": True,
                         "last_seen_at": now}
                if dynamic:
                    entry.update(scope=ownership["scope"], limit_per_minute=ownership["limit_per_minute"],
                                 expires_at=ownership.get("expires_at"))
                inventory.append(entry)
            existing = json.loads(self.journal.read("waf_rule_inventory").get("document", "[]"))
            present = {rule["rule_id"] for rule in inventory}
            cutoff = (clock() - timedelta(minutes=30)).isoformat()
            inventory.extend({**rule, "active": False} for rule in existing if rule["rule_id"] not in present
                             and rule.get("last_seen_at", "") > cutoff)
            self.journal.set("waf_rule_inventory", {"document": canonical(inventory), "updated_at": now})
            return True
        except (BotoCoreError, ClientError, KeyError, ValueError):
            LOG.warning("WAF inventory temporarily unavailable")
            return False

    def refresh_historical_telemetry(self, end):
        """Advance settled-minute checkpoints while holding the Watcher lease."""
        historical_end = end.replace(second=0, microsecond=0) - timedelta(minutes=1)
        key = "watcher_aggregation"
        checkpoints = self.journal.read(key)
        last_persisted = checkpoints.get("last_persisted_minute_end")
        last_inventory = checkpoints.get("last_inventory_minute_end")
        updated = {name: value for name, value in (
            ("last_persisted_minute_end", last_persisted), ("last_inventory_minute_end", last_inventory)) if value}

        if not last_persisted or last_persisted < historical_end.isoformat():
            # Catch up a missed minute on a later acquired invocation, bounded
            # to the historical chart horizon and one minute of logs per tick.
            earliest = historical_end - timedelta(minutes=self.workload.window_minutes + 1)
            minute_start = max(datetime.fromisoformat(last_persisted), earliest) if last_persisted else historical_end - timedelta(minutes=1)
            minute_end = minute_start + timedelta(minutes=1)
            # Re-read the preceding minute alongside the new minute to
            # reconcile delivery after the first historical capture.
            historical = self.evidence.query(Window(minute_start - timedelta(minutes=1), minute_end), self.workload)
            try:
                if persist(self.journal.client, os.environ["TELEMETRY_TABLE"], self.workload, historical):
                    updated["last_persisted_minute_end"] = minute_end.isoformat()
            except ValueError:
                LOG.warning("Historical telemetry capture incomplete")

        # Track inventory separately so an incomplete log capture cannot
        # suppress this refresh, and an inventory failure remains retryable.
        if not last_inventory or last_inventory < historical_end.isoformat():
            if self.refresh_rule_inventory():
                updated["last_inventory_minute_end"] = historical_end.isoformat()

        if (updated.get("last_persisted_minute_end") != last_persisted
                or updated.get("last_inventory_minute_end") != last_inventory):
            self.journal.set(key, updated)

    def investigate(self, event, *, deadline=None):
        now = clock()
        scheduled = datetime.fromisoformat(event["time"].replace("Z", "+00:00")) + timedelta(seconds=event.get("offset", 0))
        if not timedelta(seconds=-5) <= now - scheduled <= timedelta(seconds=40):
            return "stale_schedule"
        end = scheduled.replace(second=scheduled.second // WATCH_INTERVAL_SECONDS * WATCH_INTERVAL_SECONDS, microsecond=0)
        previous = self.journal.read("watcher_state")
        if previous and end.isoformat() <= previous["window_end"]:
            return "duplicate" if end.isoformat() == previous["window_end"] else "stale"
        window = Window(end - timedelta(minutes=self.workload.window_minutes + 1), end)
        evidence = self.evidence.query(window, self.workload, replay_keys=True)
        self.refresh_historical_telemetry(end)
        previous_state = json.loads(previous["document"]) if previous else {}
        # Migrate the previous cooldown deployment using only GetItem on
        # deterministic incident keys (WatcherRole has no GSI Query right).
        if "episodes" not in previous_state and previous_state.get("last_investigated"):
            cutoff = (end - timedelta(minutes=self.workload.detection.recovery_minutes)).isoformat()
            episodes = []
            for first in sorted(set(previous_state["last_investigated"].values())):
                if first < cutoff:
                    continue
                item = self.journal.read("incident#" + incident_id_for(self.workload.workload_id, first))
                if not item:
                    continue
                incident = json.loads(item["document"])["incident"]
                latest = incident.get("latest_observation", {})
                last = latest.get("window", {}).get("end", first)
                if last >= cutoff:
                    profile = latest.get("profile") or observation_profile(
                        incident["evidence"], incident["watcher_signals"], incident["initial_hypotheses"])
                    episodes.append({"opened_end": first, "latest_end": last, "profile": profile})
            for item in previous_state.get("pending_investigations", []):
                if item["end"] >= cutoff:
                    episodes.append({"opened_end": item["end"], "latest_end": item["end"],
                                     "profile": {"mechanisms": sorted(item["hypotheses"] or item["signals"]), "shape": {}}})
            previous_state["episodes"] = episodes[-8:]
        assessment = assess_window(self.workload, evidence, window, previous_state,
                                   cadence_seconds=WATCH_INTERVAL_SECONDS,
                                   freeze_baseline=bool(self.journal.active_incidents() or previous_state.get("pending_investigations")))
        if assessment.decision in {"duplicate", "stale"}:
            return assessment.decision
        cutoff = (now - timedelta(minutes=5)).isoformat()
        pending = [item for item in assessment.state.get("pending_investigations", []) if item["end"] > cutoff]
        if assessment.decision == "EXISTING_INCIDENT_UPDATED":
            episode_end = assessment.episode_end
            if any(item["end"] == episode_end for item in pending):
                assessment.decision = "INVESTIGATION_PENDING"
            elif not self.journal.update_observation(incident_id_for(self.workload.workload_id, episode_end),
                                                      latest_observation(assessment, window, settled=False)):
                # A rejected settlement or interrupted worker never owns an
                # episode indefinitely. Reserve a fresh observation instead.
                assessment.state["episodes"] = [item for item in assessment.state["episodes"]
                                                if item["opened_end"] != episode_end]
                profile = observation_profile(assessment.blocks, assessment.signals, assessment.hypotheses)
                assessment.state["episodes"].append({"opened_end": end.isoformat(),
                                                     "latest_end": end.isoformat(), "profile": profile})
                assessment.episode_end = end.isoformat()
                assessment.decision = "NEW_ANOMALY"
        if assessment.decision == "NEW_ANOMALY":
            if len(pending) < 4:
                pending = [*pending, {"end": end.isoformat(), "baseline": assessment.baseline,
                                     "signals": assessment.signals, "hypotheses": assessment.hypotheses,
                                     "anomaly_streak": assessment.state["anomaly_streak"],
                                     "signal_streaks": assessment.state["signal_streaks"]}]
            else:
                assessment.state["episodes"] = [item for item in assessment.state["episodes"]
                                                if item["opened_end"] != end.isoformat()]
                assessment.decision = "INVESTIGATION_CAPACITY"
        due = next((item for item in pending if now >= datetime.fromisoformat(item["end"]) + timedelta(seconds=EVIDENCE_SETTLE_SECONDS)), None)
        # Reserve an exact investigation before inference to avoid duplicate calls.
        assessment.state["pending_investigations"] = [item for item in pending if item is not due]
        # The settled dashboard minute lies inside the last two capture buckets.
        # Their independent, complete empty reads establish idle for that exact
        # minute without writing synthetic request events or changing detection.
        capture = evidence.summary["coverage"]
        recent = evidence.minutes[-2:]
        idle_end = None
        if (len(recent) == 2 and datetime.fromisoformat(capture["collected_at"]) >= end
                and all(capture[source].get("truncated") is False and capture[source].get("malformed") == 0
                        for source in ("app", "waf"))
                and all(row["app_requests"] == 0 and row["waf_requests"] == 0 for row in recent)):
            idle_end = (end - timedelta(seconds=INGESTION_BUFFER_SECONDS)).isoformat()
        # Direct-log lower bounds for the exact settled dashboard interval.
        # They can identify subscription gaps even if neither stream reached
        # DynamoDB yet; they never establish complete mitigation evidence.
        settled_end = end - timedelta(seconds=INGESTION_BUFFER_SECONDS)
        settled_start = settled_end - timedelta(minutes=1)
        direct = {"end": settled_end.isoformat(), "complete": False}
        if evidence.replay is not None:
            settled_rows = [row for row in evidence.replay if settled_start <= row.timestamp < settled_end]
            app_rows = [row for row in settled_rows if row.source == "app"]
            blocked = [row for row in settled_rows if row.source == "waf" and row.waf_disposition == "BLOCK"]
            direct = {"end": settled_end.isoformat(), "complete": True,
                      "app": len(app_rows), "blocked_waf": len(blocked),
                      "oldest_app_at": min((row.timestamp.isoformat() for row in app_rows), default=None),
                      "oldest_blocked_at": min((row.timestamp.isoformat() for row in blocked), default=None)}
        watcher_fields = {
            "window_end": end.isoformat(), "document": canonical(assessment.state),
            "idle_observation_end": idle_end, "settled_direct_observation": direct,
            "expires_at": int(now.timestamp()) + self.workload.aggregate_ttl_seconds,
        }
        try:
            self.journal.write([self.journal.put("watcher_state", watcher_fields,
                                                "attribute_not_exists(window_end) OR window_end < :end", {":end": end.isoformat()})])
        except Conflict:
            return "duplicate"
        if not due:
            return assessment.decision
        # Fast detection is provisional; settle the exact observation before
        # model/sandbox/approval preparation, preserving the existing safety gate.
        settled_end = datetime.fromisoformat(due["end"])
        window = Window(settled_end - timedelta(minutes=self.workload.window_minutes + 1), settled_end)
        evidence = self.evidence.query(window, self.workload, replay_keys=True)
        if any(evidence.summary["coverage"][source].get(key) for source in ("app", "waf")
               for key in ("truncated", "malformed")):
            return "insufficient_evidence"
        blocks = evidence_blocks([*due["baseline"], evidence.minutes[-1]])
        signals, hypotheses = detect(blocks, self.workload.detection)
        if not signals or (not set(signals).intersection(due["signals"])
                           and not set(hypotheses).intersection({"bot_flood", "scraping", "slow_database"})):
            return "insufficient_evidence"
        settled = Assessment("NEW_ANOMALY", {"anomaly_streak": due["anomaly_streak"], "signal_streaks": due["signal_streaks"]},
                             blocks, signals, hypotheses, due["baseline"])
        # The deterministic observation ID protects retries from repeating model work.
        if self.journal.read("incident#" + incident_id_for(self.workload.workload_id, due["end"])):
            return assessment.decision
        # Settlement can change a provisional profile. Compare it again with
        # earlier journaled episodes before charging any model calls.
        profile = observation_profile(blocks, signals, hypotheses)
        episodes = assessment.state.get("episodes", [])
        for episode in reversed(episodes):
            if not episode["opened_end"] < due["end"] or episode["latest_end"] < (
                    settled_end - timedelta(minutes=self.workload.detection.recovery_minutes)).isoformat():
                continue
            incident_id = incident_id_for(self.workload.workload_id, episode["opened_end"])
            item = self.journal.read("incident#" + incident_id)
            if not item:
                continue
            incident = json.loads(item["document"])["incident"]
            prior_profile = observation_profile(incident["evidence"], incident["watcher_signals"],
                                                incident["initial_hypotheses"])
            if same_episode(prior_profile, profile):
                self.journal.update_observation(incident_id, latest_observation(settled, window, settled=True))
                reserved = next((entry for entry in episodes if entry["opened_end"] == due["end"]), None)
                if reserved:
                    episode["latest_end"] = max(episode["latest_end"], reserved["latest_end"])
                    episodes.remove(reserved)
                watcher_fields["document"] = canonical(assessment.state)
                self.journal.write([self.journal.put("watcher_state", watcher_fields, "window_end = :end",
                                                     {":end": end.isoformat()})])
                return "EXISTING_INCIDENT_UPDATED"
        # The settled attack profile is authoritative for future deduplication.
        reserved = next((item for item in episodes if item["opened_end"] == due["end"]), None)
        if reserved and reserved["profile"] != profile:
            reserved["profile"] = profile
            watcher_fields["document"] = canonical(assessment.state)
            self.journal.write([self.journal.put("watcher_state", watcher_fields, "window_end = :end",
                                                 {":end": end.isoformat()})])
        reasoner = None
        if self.model_available(now) and settled.signals != ["request_drop"]:
            from frostwatch.bedrock_analyst import AdaptiveBedrockAnalyst, BedrockAnalyst
            strategy = os.environ.get("ANALYST_STRATEGY", "adaptive")
            analyst = {"adaptive": AdaptiveBedrockAnalyst, "fixed": BedrockAnalyst}[strategy]
            reasoner = analyst(self.session, reserve=self.reserve_model_call, deadline=deadline)
        incident = build_incident(self.workload, evidence, window, settled, reasoner,
                                  lambda: cache_probe(self.client("lambda"), os.environ["APP_ARN"], self.workload))
        incident["audit_events"] = [{"timestamp": incident["opened_at"], "state": incident["state"],
                                     "actor": "frostwatch", "message": "Scheduled investigation recorded."}]
        proposal = next((entry for entry in incident["proposed_actions"]
                         if entry["action_id"] == incident["selected_action"]), None)
        if not proposal:
            self.journal.observe(incident)
            return "NEW_ANOMALY"
        before = self.evidence.measure(Window(settled_end - timedelta(minutes=1), settled_end), self.workload,
                                       scope=proposal["route_group"],
                                       target_binding=self.targets[proposal["type"]].binding)
        self.response.prepare(incident, proposal["action_id"], before)
        return "NEW_ANOMALY"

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
    started = clock()
    journal = DynamoJournal(boto3.client("dynamodb", config=AWS_CALLS), os.environ["JOURNAL_TABLE"],
                            Workload.load().workload_id)
    decision, failure = "error", None
    try:
        runtime = Runtime()
        with journal.lease("watcher", 100) as acquired:
            if not acquired:
                decision = "worker_busy"
            else:
                deadline = monotonic() + context.get_remaining_time_in_millis() / 1000 - RESPONSE_TIME_MARGIN
                decision = runtime.investigate(event, deadline=deadline)
    except Exception as error:
        failure = type(error).__name__
        LOG.warning("Watcher execution failed: %s", failure)
    finally:
        completed = clock().isoformat()
        run_at = started.isoformat()
        state = json.loads(journal.read("watcher_state").get("document", "{}"))
        for _ in range(3):
            previous = journal.read("watcher_health")
            revision = int(previous.get("revision", 0))
            health = json.loads(previous.get("document", "{}"))
            latest_attempt = run_at >= (health.get("last_run_at") or "")
            if latest_attempt:
                health["last_run_at"] = run_at
            if decision == "worker_busy" and not failure:
                # Normal contention is a running worker, not an execution
                # failure. Keep any outstanding error until a real success.
                if latest_attempt:
                    health["last_decision"] = decision
                    if not health.get("last_error"):
                        health["status"] = "running"
                health.setdefault("last_error", None)
                health.setdefault("consecutive_failures", 0)
            elif run_at >= (health.get("last_completed_run_at") or ""):
                # A later busy attempt may finish before the acquired worker.
                # Order substantive outcomes independently of attempted runs.
                health.update(last_completed_run_at=run_at, last_decision=decision)
                if failure:
                    health.update(status="degraded", last_error=failure,
                                  consecutive_failures=health.get("consecutive_failures", 0) + 1)
                elif decision == "stale_schedule":
                    if not health.get("last_error"):
                        health["status"] = "delayed"
                else:
                    health.update(status="healthy", last_error=None, consecutive_failures=0,
                                  last_success_at=max(health.get("last_success_at") or "", completed))
            health.update(interval_seconds=WATCH_INTERVAL_SECONDS, observation_window_seconds=60,
                          baseline_window_minutes=Workload.load().window_minutes,
                          baseline_minutes_collected=len(state.get("healthy_minutes") or state.get("warmup_minutes", [])),
                          baseline_ready=len(state.get("healthy_minutes", [])) == Workload.load().window_minutes,
                          baseline_frozen=bool(state.get("recovering")),
                          pending_investigations=[{"observation_end": item["end"], "signals": item["signals"],
                                                   "hypotheses": item["hypotheses"],
                                                   "eligible_at": (datetime.fromisoformat(item["end"]) + timedelta(
                                                       seconds=EVIDENCE_SETTLE_SECONDS)).isoformat()}
                                                  for item in state.get("pending_investigations", [])])
            try:
                journal.write([journal.put("watcher_health", {"revision": revision + 1, "document": canonical(health)},
                                           "revision = :revision" if revision else "attribute_not_exists(record_key)",
                                           {":revision": revision} if revision else None)])
                break
            except Conflict:
                continue
    return {"decision": decision}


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
