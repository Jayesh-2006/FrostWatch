"""Operator-gated mitigation lifecycle for a single durable SQLite worker."""

from contextlib import contextmanager
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from hmac import compare_digest
import json
import sqlite3
from typing import Callable

from frostwatch.policy import APPROVAL_WINDOW, canonical, digest, evaluate
from frostwatch.response_types import MitigationTarget, Snapshot, StaleTarget
from frostwatch.verification import Measurements, PROPAGATION, compare
from frostwatch.workload import Workload


VERIFICATION_TIMEOUT = timedelta(minutes=4)


class Response:
    def __init__(self, store: sqlite3.Connection, workload: Workload, targets: dict[str, MitigationTarget],
                 paused: Callable[[], bool], *, clock=lambda: datetime.now(timezone.utc),
                 allow_live: bool = False):
        self.store, self.workload, self.targets = store, workload, targets
        self.paused, self.clock, self.allow_live = paused, clock, allow_live
        with self.store:
            self.store.execute("""CREATE TABLE IF NOT EXISTS mitigations (
                incident_id TEXT PRIMARY KEY, workload_id TEXT NOT NULL, active INTEGER NOT NULL, document TEXT NOT NULL
            )""")
            self.store.execute("""CREATE UNIQUE INDEX IF NOT EXISTS mitigation_active_workload
                                ON mitigations(workload_id) WHERE active = 1""")

    @contextmanager
    def _transaction(self):
        with self.store:
            self.store.execute("BEGIN IMMEDIATE")
            yield

    def _load(self, incident_id: str) -> dict:
        row = self.store.execute("SELECT document FROM mitigations WHERE incident_id = ? AND workload_id = ?",
                                 (incident_id, self.workload.workload_id)).fetchone()
        if row is None:
            raise ValueError("unknown_response_incident")
        return json.loads(row[0])

    def _save(self, record: dict) -> None:
        incident = record["incident"]
        self.store.execute("""INSERT INTO mitigations VALUES (?, ?, ?, ?)
            ON CONFLICT(incident_id) DO UPDATE SET active = excluded.active, document = excluded.document""",
            (incident["incident_id"], incident["workload_id"], record["active"], canonical(record)))

    def _event(self, incident: dict, state: str, message: str, actor: str = "frostwatch") -> None:
        incident["state"] = state
        incident["audit_events"].append({"timestamp": self.clock().isoformat(), "state": state,
                                         "actor": actor, "message": message})
        incident["incident_report"] = {"state": state, "summary": message,
                                       "action_id": incident["selected_action"],
                                       "verification": incident.get("verification"),
                                       "rollback": incident.get("rollback")}

    def _decision(self, incident: dict, proposal: dict, sandbox: dict, target: MitigationTarget, **phase):
        try:
            paused = self.paused()
        except Exception:
            paused = True
        return asdict(evaluate(self.workload, incident, proposal, sandbox, self.clock(),
                               paused=paused is not False, live_binding=target.live_binding, **phase))

    def _material(self, record: dict) -> dict:
        incident = record["incident"]
        return {"incident_id": incident["incident_id"], "workload_id": incident["workload_id"],
                "proposal": record["proposal"], "sandbox": record["sandbox"], "snapshot": record["snapshot"],
                "before": record["before"], "registration": record["registration"],
                "policy_version": incident["policy"]["cedar_policy_version"],
                "expires_at": incident["policy"]["expires_at"]}

    def _target(self, record: dict) -> tuple[MitigationTarget, Snapshot]:
        target = self.targets[record["proposal"]["type"]]
        snapshot = Snapshot(**record["snapshot"])
        if target.binding != snapshot.binding:
            raise StaleTarget("registered_target_changed")
        return target, snapshot

    def prepare(self, incident: dict, action_id: str, before: Measurements | None = None) -> dict:
        """Select a draft from a trusted internal incident. External payloads carry IDs only."""
        incident = json.loads(canonical(incident))
        if incident["workload_id"] != self.workload.workload_id:
            raise ValueError("workload_mismatch")
        proposals = [item for item in incident["proposed_actions"] if item["action_id"] == action_id]
        sandbox = [item for item in incident.get("sandbox_results", []) if item["action_id"] == action_id]
        if len(proposals) != 1:
            raise ValueError("unknown_or_ambiguous_action")
        proposal = proposals[0]
        sandbox = sandbox[0] if len(sandbox) == 1 else {}
        target = self.targets.get(proposal["type"])
        with self._transaction():
            existing = self.store.execute("SELECT 1 FROM mitigations WHERE incident_id = ?",
                                          (incident["incident_id"],)).fetchone()
            if existing:
                return self._load(incident["incident_id"])["incident"]
            incident.update(selected_action=action_id, audit_events=[])
            record = {"incident": incident, "proposal": proposal, "sandbox": sandbox, "active": False}
            policy = self._decision(incident, proposal, sandbox, target) if target else {
                "decision": "Forbid", "allowed": False, "reasons": ["no_mutation_target"],
            }
            incident["policy"] = policy
            if policy["allowed"]:
                try:
                    now = self.clock()
                    if target.live_binding is not None and not self.allow_live:
                        raise ValueError("live_responder_disabled")
                    if (before is None or before.scope != proposal["route_group"] or before.owned_rule is not None
                            or not before.usable(self._source(target), target.binding, now,
                                                            datetime.fromisoformat(sandbox["window"]["start"]))
                            or {"start": before.start, "end": before.end} != sandbox["window"]):
                        raise ValueError("pre_apply_measurements_missing_or_stale")
                    record.update(snapshot=asdict(target.snapshot(proposal)), before=asdict(before),
                                  registration=digest(asdict(self.workload)))
                except Exception as error:
                    reason = str(error) if type(error) is ValueError else type(error).__name__
                    policy.update(decision="Forbid", allowed=False, reasons=[reason])
            if policy["allowed"]:
                policy["expires_at"] = (self.clock() + APPROVAL_WINDOW).isoformat()
                policy["proposal_digest"] = digest(self._material(record))
                incident["approval"] = {"status": "pending", "proposal_digest": policy["proposal_digest"],
                                        "expires_at": policy["expires_at"]}
                self._event(incident, "PENDING_APPROVAL", "Exact sandboxed action awaiting operator decision.")
            else:
                self._event(incident, "REJECTED", policy["reasons"][0])
            self._save(record)
            return incident

    @staticmethod
    def _source(target: MitigationTarget) -> str:
        return "owned_cloudwatch" if target.live_binding is not None else "isolated"

    def decide(self, incident_id: str, proposal_digest: str, *, operator: str, approve: bool) -> dict:
        """The caller must authenticate and authorize the operator before invoking this method."""
        if not isinstance(operator, str) or not operator.strip() or len(operator) > 160 or type(approve) is not bool:
            raise ValueError("authenticated_operator_decision_required")
        with self._transaction():
            record = self._load(incident_id)
            incident = record["incident"]
            approval = incident.get("approval")
            if not approval or not isinstance(proposal_digest, str) or not proposal_digest.isascii() or not compare_digest(
                    proposal_digest, approval["proposal_digest"]):
                raise ValueError("approval_digest_mismatch")
            if approval["status"] != "pending":
                return incident
            now = self.clock()
            if now >= datetime.fromisoformat(approval["expires_at"]):
                approval["status"] = "expired"
                self._event(incident, "EXPIRED", "Operator decision window expired.")
            else:
                approval.update(status="approved" if approve else "rejected",
                                decided_at=now.isoformat(), decided_by=operator)
                self._event(incident, "PENDING_APPROVAL" if approve else "REJECTED",
                            "Operator approved the exact action." if approve else "Operator rejected the action.",
                            operator)
            self._save(record)
            return incident

    def _gate(self, record: dict) -> str | None:
        incident = record["incident"]
        try:
            target, _ = self._target(record)
            if target.live_binding is not None and not self.allow_live:
                return "live_responder_disabled"
            approval = incident.get("approval", {})
            if approval.get("status") != "approved" or not approval.get("decided_by"):
                return "approval_required"
            if self.clock() >= datetime.fromisoformat(approval["expires_at"]):
                return "approval_expired"
            if not compare_digest(digest(self._material(record)), approval["proposal_digest"]):
                return "approval_digest_mismatch"
            if digest(asdict(self.workload)) != record["registration"]:
                return "workload_registration_changed"
            decision = self._decision(incident, record["proposal"], record["sandbox"], target,
                                      applying=True, approved=True)
            if not decision["allowed"]:
                return decision["reasons"][0]
            if decision["cedar_policy_version"] != incident["policy"]["cedar_policy_version"]:
                return "policy_changed"
        except Exception:
            return "target_or_policy_recheck_failed"
        return None

    def apply(self, incident_id: str) -> dict:
        with self._transaction():
            record = self._load(incident_id)
            incident = record["incident"]
            if incident["state"] != "PENDING_APPROVAL" or incident["approval"]["status"] != "approved":
                return incident
            if self.store.execute("SELECT 1 FROM mitigations WHERE workload_id = ? AND active = 1",
                                  (self.workload.workload_id,)).fetchone():
                return incident
            if reason := self._gate(record):
                return self._apply_denied(record, reason)
            expires = self.clock() + timedelta(seconds=record["proposal"]["ttl_seconds"])
            record.update(active=True, mitigation_expires_at=expires.isoformat())
            incident["execution"] = {"status": "applying", "applied_actions": [],
                                     "rollback_snapshot_available": True}
            self._event(incident, "APPLYING", "Rollback snapshot committed before mutation.")
            self._save(record)

        # Keep the write transaction across the bounded target call. A crashed
        # worker leaves the committed APPLYING intent for cleanup, never replay.
        with self._transaction():
            record = self._load(incident_id)
            incident = record["incident"]
            if incident["state"] != "APPLYING":
                return incident
            if self.clock() >= expires:
                return self._apply_denied(record, "mitigation_expired")
            if reason := self._gate(record):
                return self._apply_denied(record, reason)
            target, snapshot = self._target(record)
            started = self.clock()
            try:
                stopped = self.paused() is not False
            except Exception:
                stopped = True
            if stopped:
                return self._apply_denied(record, "paused")
            if started >= datetime.fromisoformat(incident["approval"]["expires_at"]):
                return self._apply_denied(record, "approval_expired")
            if started >= expires:
                return self._apply_denied(record, "mitigation_expired")
            try:
                target.apply(snapshot)
            except StaleTarget:
                return self._apply_denied(record, "target_version_changed")
            except Exception as error:
                incident["execution"].update(status="apply_uncertain", error=type(error).__name__)
                self._begin_rollback(record, "apply_failed_or_outcome_uncertain")
                return self._restore(record)
            record["applied_at"] = self.clock().isoformat()
            incident["execution"].update(status="submitted", applied_actions=[{
                "action_id": record["proposal"]["action_id"], "target_ref": self.workload.workload_id,
                "applied_at": record["applied_at"], "expires_at": expires.isoformat(),
                "snapshot_id": digest(record["snapshot"]),
            }])
            incident["verification"] = {"status": "waiting", "before_after": {"before": record["before"], "after": None}}
            self._event(incident, "VERIFYING", "Target accepted mutation. Waiting for post-apply evidence.")
            if self.clock() >= expires or self.clock() - started >= timedelta(seconds=60):
                self._begin_rollback(record, "apply_exceeded_time_budget")
                return self._restore(record)
            self._save(record)
            return incident

    def _apply_denied(self, record: dict, reason: str) -> dict:
        incident = record["incident"]
        record["active"] = False
        if "execution" in incident:
            incident["execution"]["status"] = "denied"
        expired = reason.endswith("expired")
        if reason == "approval_expired":
            incident["approval"]["status"] = "expired"
        self._event(incident, "EXPIRED" if expired else "REJECTED", reason)
        self._save(record)
        return incident

    def tick(self, incident_id: str, after: Measurements | None = None) -> dict:
        """Drive verification and TTL cleanup even while new applies are paused."""
        with self._transaction():
            record = self._load(incident_id)
            incident = record["incident"]
            now = self.clock()
            if incident["state"] == "PENDING_APPROVAL" and now >= datetime.fromisoformat(
                    incident["approval"]["expires_at"]):
                return self._apply_denied(record, "approval_expired")
            if not record["active"] or incident["state"] == "NEEDS_REVIEW":
                return incident
            if incident["state"] == "APPLYING":
                self._begin_rollback(record, "interrupted_apply")
            if incident["state"] == "ROLLING_BACK":
                return self._restore(record)
            expires = datetime.fromisoformat(record["mitigation_expires_at"])
            deadline = expires if incident["state"] == "RESOLVED" else min(
                expires, datetime.fromisoformat(record["applied_at"]) + VERIFICATION_TIMEOUT)
            if now >= deadline:
                reason = "ttl_expired" if incident["state"] == "RESOLVED" else "verification_timed_out"
                self._begin_rollback(record, reason)
                return self._restore(record)
            if incident["state"] == "RESOLVED":
                return incident
            earliest = datetime.fromisoformat(record["applied_at"]) + PROPAGATION
            if now < earliest:
                return incident
            verification = incident["verification"]
            try:
                target, snapshot = self._target(record)
                present = target.present(snapshot)
            except Exception:
                self._begin_rollback(record, "applied_state_unreadable")
                return self._restore(record)
            if not present:
                self._begin_rollback(record, "applied_state_inconsistent")
                return self._restore(record)
            incident["execution"]["status"] = "confirmed"
            expected = self._measurement_inputs(record, snapshot)
            if (after and after.scope == expected["scope"] and after.owned_rule == expected["owned_rule"]
                    and after.usable(self._source(target), target.binding, now, earliest)):
                verification["before_after"]["after"] = asdict(after)
                status, reason = compare(record["proposal"]["type"], Measurements(**record["before"]), after)
                verification.update(status=status, summary=reason, verified_at=now.isoformat())
                if status == "regression":
                    self._begin_rollback(record, reason)
                    return self._restore(record)
                if status == "recovered":
                    self._event(incident, "RESOLVED", reason)
            self._save(record)
            return incident

    def _begin_rollback(self, record: dict, reason: str) -> None:
        incident = record["incident"]
        incident["rollback"] = {"status": "pending", "reason": reason, "started_at": self.clock().isoformat()}
        verification = incident.setdefault("verification", {"before_after": {"before": record["before"], "after": None}})
        if verification.get("status") not in {"recovered", "regression"}:
            verification.update(status="failed", summary=reason)
        verification.update(rollback_triggered=True, rollback_verified=False)
        self._event(incident, "ROLLING_BACK", reason)

    def _restore(self, record: dict) -> dict:
        incident = record["incident"]
        rollback = incident["rollback"]
        try:
            target, snapshot = self._target(record)
            target.restore(snapshot)
            if target.live_binding is not None:
                # Reconcile again after propagation, including ambiguous writes
                # whose first read still showed the pre-apply configuration.
                if "confirm_after" not in rollback:
                    rollback["confirm_after"] = (self.clock() + PROPAGATION).isoformat()
                if self.clock() < datetime.fromisoformat(rollback["confirm_after"]):
                    self._save(record)
                    return incident
        except Exception as error:
            rollback.update(status="failed", error=type(error).__name__)
            self._event(incident, "NEEDS_REVIEW", "Rollback could not confirm restoration.")
        else:
            rollback.update(status="restored", verified_at=self.clock().isoformat())
            incident["verification"]["rollback_verified"] = True
            incident["execution"]["status"] = "restored"
            record["active"] = False
            self._event(incident, "ROLLED_BACK", "Owned target configuration restored and checked.")
        self._save(record)
        return incident

    def rollback(self, incident_id: str) -> dict:
        """Recover an owned active mutation using the original approval and snapshot."""
        with self._transaction():
            record = self._load(incident_id)
            if not record["active"]:
                return record["incident"]
            if record["incident"]["state"] != "ROLLING_BACK":
                self._begin_rollback(record, "operator_requested_restore")
            return self._restore(record)

    def active_incidents(self) -> list[str]:
        return [row[0] for row in self.store.execute(
            "SELECT incident_id FROM mitigations WHERE workload_id = ? AND active = 1",
            (self.workload.workload_id,))]

    def get(self, incident_id: str) -> dict:
        return self._load(incident_id)["incident"]

    def measurement_inputs(self, incident_id: str) -> dict:
        """Return the trusted scope and rule selector for the read-only verifier."""
        record = self._load(incident_id)
        _, snapshot = self._target(record)
        return self._measurement_inputs(record, snapshot)

    @staticmethod
    def _measurement_inputs(record: dict, snapshot: Snapshot) -> dict:
        cache = record["sandbox"].get("cache_observation") or {}
        return {"scope": record["proposal"]["route_group"], "target_binding": snapshot.binding,
                "owned_rule": snapshot.desired.get("Name"), "cache_max_age_seconds": cache.get("max_age_seconds", 0)}
