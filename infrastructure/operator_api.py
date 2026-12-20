"""Authenticated API Gateway REST proxy for the registered workload."""
from dataclasses import asdict
from datetime import datetime, timezone
import json
import os
import re
from uuid import UUID

import boto3
from botocore.exceptions import BotoCoreError, ClientError

from frostwatch.response import Response
from frostwatch.workload import Workload
from infrastructure.mitigation_targets import AWS_CALLS
from infrastructure.operator_journal import Conflict, DynamoJournal
from infrastructure import simulation_api
from infrastructure.live_telemetry import snapshot
from infrastructure.settings import PERMANENT_PATH_RULE, PERMANENT_RATE_RULE


def respond(status, payload, origin=None):
    headers = {"Content-Type": "application/json", "Cache-Control": "no-store", "Vary": "Origin"}
    if origin:
        headers["Access-Control-Allow-Origin"] = origin
    return {"statusCode": status, "headers": headers,
            "body": "" if status == 204 else json.dumps(payload, separators=(",", ":"), allow_nan=False)}


def error(status, code, origin, message=None):
    return respond(status, {"error": code, "message": message or code.replace("_", " ")}, origin)


def body_field(event, field, value_type):
    body = event.get("body")
    if type(body) is not str or len(body) > 512 or event.get("isBase64Encoded"):
        raise ValueError("invalid_body")
    pairs = json.loads(body, object_pairs_hook=lambda entries: entries)
    if (not isinstance(pairs, list) or len(pairs) != 1 or not isinstance(pairs[0], tuple)
            or pairs[0][0] != field or type(pairs[0][1]) is not value_type):
        raise ValueError("invalid_body")
    return pairs[0][1]


def authorized_groups(claims, client_id, issuer):
    if (claims.get("token_use") != "access" or claims.get("client_id") != client_id
            or claims.get("iss") != issuer or type(claims.get("sub")) is not str):
        raise ValueError("invalid_operator_token")
    UUID(claims["sub"])
    groups = claims.get("cognito:groups", "")
    if isinstance(groups, str):
        groups = re.split(r"[, ]+", groups.strip("[] "))
    return set(groups)


def handle(event, workload, journal, *, allowed_origin, client_id, issuer, live_apply,
           simulations=None, fault_enabled=False, telemetry_table=None):
    headers = {name.lower(): value for name, value in (event.get("headers") or {}).items()}
    origin = allowed_origin if headers.get("origin") == allowed_origin else None
    method = event.get("httpMethod")
    if method == "OPTIONS":
        response = respond(204, None, origin)
        response["headers"].update({"Access-Control-Allow-Methods": "GET,POST,OPTIONS",
                                    "Access-Control-Allow-Headers": "Authorization,Content-Type",
                                    "Access-Control-Max-Age": "300"})
        return response if origin else error(403, "origin_denied", None)
    claims = (event.get("requestContext") or {}).get("authorizer", {}).get("claims") or {}
    try:
        groups = authorized_groups(claims, client_id, issuer)
    except (TypeError, ValueError):
        return error(401, "invalid_operator_token", origin)
    if not groups.intersection({"readers", "operators"}) or (method != "GET" and "operators" not in groups):
        return error(403, "operator_access_denied", origin)

    if simulations is not None and event.get("resource") in {
        "/workloads/{workloadId}/simulations", "/workloads/{workloadId}/simulations/{simulationId}",
        "/workloads/{workloadId}/simulations/{simulationId}/stop",
    }:
        try:
            status, payload = simulation_api.request(event, workload, journal, simulations, claims["sub"],
                                                     live_apply, fault_enabled)
            return respond(status, payload, origin)
        except simulation_api.SimulationError as exc:
            return error(exc.status, exc.code, origin)
        except (BotoCoreError, ClientError):
            return error(503, "simulation_unavailable", origin)

    return operator_request(event, workload, journal, actor=claims["sub"],
                            live_apply=live_apply, origin=origin, fault_enabled=fault_enabled,
                            telemetry_table=telemetry_table)


def watcher_health(journal):
    item = journal.read("watcher_health")
    if not item:
        return None
    health = json.loads(item["document"])
    now = datetime.now(timezone.utc)
    # A fresh contention heartbeat reports that another invocation owns the
    # lease, while an outstanding execution error remains visible until success.
    last_run = health.get("last_run_at")
    if health.get("last_error"):
        return health
    if health.get("status") == "running" and last_run and (now - datetime.fromisoformat(last_run)).total_seconds() <= 45:
        return health
    last = health.get("last_success_at")
    if not last or (now - datetime.fromisoformat(last)).total_seconds() > 45:
        health["status"] = "stale"
    return health


def incident_summary(journal):
    active_ids = journal.active_incidents()
    record = journal.load(active_ids[0]) if active_ids else None
    incident = record["incident"] if record else next((row for row in journal.recent(limit=5)
                  if row["state"] in {"PLANNED", "PENDING_APPROVAL", "APPLYING", "VERIFYING", "ROLLING_BACK", "NEEDS_REVIEW"}), None)
    current = None
    if incident:
        approval = incident.get("approval") or {}
        current = {key: incident.get(key) for key in ("incident_id", "primary_type", "severity", "state", "opened_at")}
        current.update(approval_status=approval.get("status"), approval_expires_at=approval.get("expires_at"))
    mitigation = None
    if record and record.get("active") and record.get("proposal") and (
            record.get("applied_at") or (incident and incident.get("state") in {
                "APPLYING", "VERIFYING", "RESOLVED", "ROLLING_BACK", "NEEDS_REVIEW"})):
        proposal = record["proposal"]
        desired = (record.get("snapshot") or {}).get("desired") or {}
        rule = desired.get("Name") if proposal["type"] == "waf_rate_limit" else None
        mitigation = {"incident_id": incident["incident_id"], "action_id": proposal["action_id"],
                      "type": proposal["type"], "route_group": proposal["route_group"], "state": incident["state"],
                      "applied_at": record.get("applied_at"), "expires_at": record.get("mitigation_expires_at"),
                      "rule_name": rule, "rule_owner": "frostwatch_dynamic" if rule else None,
                      "rollback_status": (incident.get("rollback") or {}).get("status")}
    return current, mitigation


def operator_request(event, workload, journal, *, actor, live_apply, origin=None, fault_enabled=False,
                     telemetry_table=None):
    """Handle a request after the transport has authenticated and authorized its operator."""
    method = event.get("httpMethod")
    resource = event.get("resource")
    params = event.get("pathParameters") or {}
    incident_id = params.get("incidentId", "")
    try:
        if resource in {"/workloads/{workloadId}/metrics", "/workloads/{workloadId}/pause"}:
            if params.get("workloadId") != workload.workload_id:
                return error(404, "unknown_workload", origin)
        if method == "GET":
            if resource == "/health":
                result = {"ok": True, "paused": journal.paused(), "live_apply_enabled": live_apply,
                          "simulation_fault_enabled": fault_enabled and not live_apply,
                          "watcher": watcher_health(journal)}
            elif resource == "/workloads/{workloadId}/metrics":
                if telemetry_table is None:
                    capture = journal.read("telemetry")
                    telemetry = json.loads(capture["document"]) if capture else None
                else:
                    inventory_record = journal.read("waf_rule_inventory")
                    inventory = json.loads(inventory_record["document"]) if inventory_record else [
                        {"rule_id": name, "owner": "admin_permanent", "action": "COUNT", "active": True}
                        for name in (PERMANENT_RATE_RULE, PERMANENT_PATH_RULE)]
                    telemetry = snapshot(telemetry_table, workload, inventory,
                                         watcher_state=journal.read("watcher_state"),
                                         ownership_lookup=lambda name: json.loads(
                                             journal.read("waf-rule#" + name).get("document", "{}")))
                current, mitigation = incident_summary(journal)
                result = {"telemetry": telemetry, "workload": asdict(workload), "paused": journal.paused(),
                          "watcher": watcher_health(journal), "current_incident": current,
                          "active_mitigation": mitigation}
            elif resource == "/incidents":
                incidents = journal.recent()
                result = {"incidents": incidents, "totals": journal.totals(incidents)}
            elif resource == "/incidents/{incidentId}":
                result = {"incident": journal.load(str(UUID(incident_id)))["incident"]}
            else:
                return error(404, "unknown_route", origin)
        elif method == "POST" and resource == "/workloads/{workloadId}/pause":
            paused = body_field(event, "paused", bool)
            journal.pause(paused, actor)
            result = {"paused": paused}
        elif method == "POST" and resource in {"/incidents/{incidentId}/approve", "/incidents/{incidentId}/reject"}:
            proposal = body_field(event, "proposal_digest", str)
            if not re.fullmatch("[0-9a-f]{64}", proposal):
                return error(400, "invalid_proposal_digest", origin)
            incident_id = str(UUID(incident_id))
            approve = resource.endswith("/approve")
            response = Response(journal, workload, {}, journal.paused)
            current = response.get(incident_id)
            if approve and not live_apply:
                return error(409, "live_apply_disabled", origin)
            if approve and journal.paused():
                return error(409, "workload_paused", origin)
            incident = response.decide(incident_id, proposal, operator=actor, approve=approve)
            decision = "approved" if approve else "rejected"
            if incident["approval"]["status"] != decision:
                return error(409, "decision_conflict", origin)
            result = {"incident": incident}
        else:
            return error(404, "unknown_route", origin)
    except KeyError:
        return error(404, "unknown_incident", origin)
    except (BotoCoreError, ClientError):
        return error(503, "journal_unavailable", origin)
    except Conflict:
        return error(409, "journal_conflict", origin)
    except ValueError as exc:
        if str(exc) == "unknown_response_incident":
            return error(404, "unknown_incident", origin)
        if str(exc) == "approval_digest_mismatch":
            return error(409, "approval_digest_mismatch", origin)
        return error(400, "invalid_request", origin)
    return respond(200, result, origin)


def handler(event, context):
    workload = Workload.load()
    journal = DynamoJournal(boto3.client("dynamodb", config=AWS_CALLS), os.environ["JOURNAL_TABLE"],
                            workload.workload_id)
    dynamo = boto3.resource("dynamodb", config=AWS_CALLS)
    return handle(event, workload, journal, allowed_origin=os.environ["OPERATOR_ORIGIN"],
                  client_id=os.environ["OPERATOR_CLIENT_ID"], issuer=os.environ["OPERATOR_ISSUER"],
                  live_apply=os.environ["LIVE_APPLY"] == "true",
                  simulations=simulation_api.Runs(dynamo.Table(os.environ["JOURNAL_TABLE"]), workload),
                  telemetry_table=dynamo.Table(os.environ["TELEMETRY_TABLE"]),
                  fault_enabled=os.environ.get("SIMULATION_FAULT_ENABLED") == "true")
