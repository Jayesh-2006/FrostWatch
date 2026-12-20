"""Independent CloudWatch subscription ingestion and bounded DynamoDB-only reads."""
import base64
from collections import Counter
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from statistics import median
from decimal import Decimal
import gzip
import hashlib
import json
import os

import boto3
from botocore.exceptions import BotoCoreError, ClientError

from frostwatch.telemetry import MAX_LOG_ROWS, RequestEvent, Window, aggregate, deduplicate, normalize_app, normalize_waf, parse_message, summarize
from frostwatch.workload import Workload
from infrastructure.mitigation_targets import AWS_CALLS
from infrastructure.settings import STAGE


STALE_SECONDS = 45
INGESTION_BUFFER_SECONDS = 30
EVENT_TTL_SECONDS = 1800
JOIN_PADDING_SECONDS = 15
PENDING_INGESTION_SECONDS = 90
WATCH_ALIGNMENT_SECONDS = 15


def event_key(source, stamp, identity=""):
    return f"live#{source}#{int(stamp.timestamp() * 1000):013d}#{identity}"


def ingest(event, context):
    workload = Workload.load()
    message = json.loads(gzip.decompress(base64.b64decode(event["awslogs"]["data"])))
    if message.get("messageType") != "DATA_MESSAGE":
        return
    if message.get("owner") != os.environ["WORKLOAD_ACCOUNT"]:
        raise ValueError("unexpected_log_owner")
    groups = {os.environ["APP_LOG_GROUP"]: "app", os.environ["WAF_LOG_GROUP"]: "waf"}
    source = groups.get(message.get("logGroup"))
    if source is None:
        raise ValueError("unexpected_log_group")
    now = datetime.now(timezone.utc)
    table = boto3.resource("dynamodb", config=AWS_CALLS).Table(os.environ["TELEMETRY_TABLE"])
    acl = os.environ["WORKLOAD_ACL"]
    source_id = f"{acl.split(':')[4]}:{os.environ['WORKLOAD_API_ID']}:{STAGE}"
    with table.batch_writer(overwrite_by_pkeys=["workload_id", "record_key"]) as writer:
        for entry in message.get("logEvents", []):
            record = parse_message(entry.get("message", ""))
            if source == "app":
                if record.get("event_type") != "request":
                    continue
                normalized = normalize_app(record, workload)
            else:
                if record.get("webaclId") != acl:
                    continue
                normalized = normalize_waf(record, workload, STAGE) if (
                    record.get("httpSourceName") == "APIGW" and record.get("httpSourceId") == source_id) else None
            stamp = normalized.timestamp if normalized else datetime.fromtimestamp(entry["timestamp"] / 1000, timezone.utc)
            if not now - timedelta(seconds=EVENT_TTL_SECONDS) < stamp <= now + timedelta(seconds=5):
                continue
            identity = normalized.gateway_request_id or normalized.request_id if normalized else None
            identifier = hashlib.sha256((identity or entry["id"]).encode()).hexdigest()
            document = asdict(normalized) if normalized else None
            if document:
                document.pop("edge_rate_key", None)
                document.pop("edge_time", None)
                document.pop("rate_scope", None)
                document["timestamp"] = stamp.isoformat()
            writer.put_item(Item={"workload_id": workload.workload_id, "record_key": event_key(source, stamp, identifier),
                                  "document": json.dumps(document, separators=(",", ":")),
                                  "received_at": now.isoformat(), "expires_at": int(stamp.timestamp()) + EVENT_TTL_SECONDS})


def read_source(table, workload, source, start, end):
    params = {"KeyConditionExpression": "workload_id = :workload AND record_key BETWEEN :start AND :end",
              "ExpressionAttributeValues": {":workload": workload.workload_id, ":start": event_key(source, start),
                                            ":end": event_key(source, end)},
              "ConsistentRead": True, "Limit": MAX_LOG_ROWS}
    rows, malformed, read = [], 0, 0
    receipts = {}
    token = None
    for _ in range(16):
        result = table.query(**params)
        token = result.get("LastEvaluatedKey")
        for item in result.get("Items", []):
            read += 1
            try:
                document = json.loads(item["document"])
                if not isinstance(document, dict):
                    raise ValueError("malformed_record")
                document["timestamp"] = datetime.fromisoformat(document["timestamp"])
                document["counted_rules"] = tuple(document.get("counted_rules", ()))
                row = RequestEvent(**document)
                received = datetime.fromisoformat(item["received_at"])
                if row.timestamp.tzinfo is None or received.tzinfo is None:
                    raise ValueError("missing_timestamp_timezone")
                rows.append(row)
                receipts[(row.gateway_request_id or row.request_id, row.timestamp)] = received
            except (ValueError, TypeError, KeyError):
                malformed += 1
        if not token or read >= MAX_LOG_ROWS:
            break
        params.update(ExclusiveStartKey=token, Limit=MAX_LOG_ROWS - read)
    return rows, {"log_records_read": read, "normalized": len(rows), "malformed": malformed,
                  "truncated": bool(token)}, receipts


def read_historical_minutes(table, workload, start, end, now):
    """Read settled whole-minute aggregates without loading historical raw events."""
    params = {"KeyConditionExpression": "workload_id = :workload AND record_key BETWEEN :start AND :end",
              "ExpressionAttributeValues": {":workload": workload.workload_id,
                                            ":start": f"aggregate#{start.isoformat()}",
                                            ":end": f"aggregate#{(end - timedelta(minutes=1)).isoformat()}"},
              "ProjectionExpression": "#metrics, #expiry, #coverage",
              "ExpressionAttributeNames": {"#metrics": "metrics", "#expiry": "expires_at", "#coverage": "coverage"},
              "ConsistentRead": True, "Limit": workload.window_minutes + 1}
    minutes = []
    # One aggregate per minute, with a bounded number of pages even if items
    # are large. Missing or expired minutes remain gaps in the historical data.
    for _ in range(workload.window_minutes + 1):
        result = table.query(**params)
        for item in result.get("Items", []):
            if int(item.get("expires_at", 0)) > now.timestamp() and isinstance(item.get("metrics"), dict):
                quality = item.get("coverage", {})
                if any(quality.get(source, {}).get(key) for source in ("app", "waf")
                       for key in ("truncated", "malformed")):
                    continue
                minutes.append(item["metrics"])
        token = result.get("LastEvaluatedKey")
        if not token:
            break
        params["ExclusiveStartKey"] = token

    def json_number(value):
        if isinstance(value, Decimal):
            return int(value) if value == value.to_integral_value() else float(value)
        raise TypeError(f"Unsupported historical metric type: {type(value).__name__}")

    # DynamoDB's resource API returns Decimal for historical numeric attributes.
    return json.loads(json.dumps(sorted(minutes, key=lambda row: row["start"]), default=json_number))


def waf_activity(rows, inventory, ownership_lookup=None):
    known_names = {rule["rule_id"] for rule in inventory}
    if ownership_lookup:
        observed_names = {name for row in rows for name in (row.terminating_rule, *row.counted_rules)
                          if name and name != "Default_Action"}
        for name in sorted(observed_names - known_names)[:32]:
            owner = ownership_lookup(name)
            if owner:
                inventory = [*inventory, {key: owner.get(key) for key in ("rule_id", "owner", "scope", "limit_per_minute", "expires_at")}]
                inventory[-1].update(active=False, action="BLOCK")
    if not inventory:
        return None
    owners = {rule["rule_id"]: rule for rule in inventory}
    matches, blocks, counts = Counter(), Counter(), Counter()
    for row in deduplicate(rows):
        if row.terminating_rule in owners:
            matches[row.terminating_rule] += 1
            blocks[row.terminating_rule] += row.waf_disposition == "BLOCK"
        for name in row.counted_rules:
            if name in owners:
                counts[name] += 1
                if name != row.terminating_rule:
                    matches[name] += 1
    result = {"source": "combined"}
    for key, owner in (("permanent_rules", "admin_permanent"), ("dynamic_rules", "frostwatch_dynamic")):
        rules = [{**rule, "matched_requests": matches[name], "blocked_requests": blocks[name],
                  "counted_requests": counts[name]} for name, rule in owners.items()
                 if rule["owner"] == owner and (rule.get("active", True) or matches[name])]
        result[key] = {"rule_count": sum(rule.get("active", True) for rule in rules),
                       "matched_requests": sum(rule["matched_requests"] for rule in rules),
                       "blocked_requests": sum(rule["blocked_requests"] for rule in rules),
                       "counted_requests": sum(rule["counted_requests"] for rule in rules), "rules": rules}
    return result


def lag_summary(values):
    return {"samples": len(values), "median": round(median(values), 3) if values else None,
            "maximum": round(max(values), 3) if values else None}


def reconcile(current_app, current_edge, all_app, all_edge, app_receipts, edge_receipts):
    """Dashboard-only joins. Keep counts in their own event-time windows."""
    apps = {row.gateway_request_id: row for row in deduplicate(all_app) if row.gateway_request_id}
    edges = {row.gateway_request_id: row for row in deduplicate(all_edge) if row.gateway_request_id}

    def matches(app, edge):
        return (app is not None and edge is not None and edge.waf_disposition == "ALLOW"
                and app.method == edge.method and app.route_group == edge.route_group
                and 0 <= (app.timestamp - edge.timestamp).total_seconds() <= JOIN_PADDING_SECONDS)

    unmatched_app = [row for row in current_app if not matches(row, edges.get(row.gateway_request_id))]
    unmatched_edge = [row for row in current_edge if not matches(apps.get(row.gateway_request_id), row)]
    preflights = [row for row in unmatched_edge if row.method == "OPTIONS" and row.waf_disposition == "ALLOW"]
    unjoined_allows = [row for row in unmatched_edge if row.method != "OPTIONS" and row.waf_disposition == "ALLOW"]
    scope_mismatches = sum(
        row.gateway_request_id in edges and not matches(row, edges[row.gateway_request_id])
        for row in current_app if row.gateway_request_id)
    current_app_ids = {row.gateway_request_id for row in current_app}
    scope_mismatches += sum(
        row.gateway_request_id in apps and row.waf_disposition == "ALLOW"
        and not matches(apps[row.gateway_request_id], row)
        for row in current_edge if row.gateway_request_id and row.gateway_request_id not in current_app_ids)
    pairs = {row.gateway_request_id for row in current_app + current_edge if row.gateway_request_id}
    pair_lags = []
    for key in pairs:
        app, edge = apps.get(key), edges.get(key)
        if matches(app, edge):
            app_received = app_receipts.get((key, app.timestamp))
            edge_received = edge_receipts.get((key, edge.timestamp))
            if app_received is not None and edge_received is not None:
                pair_lags.append(max(0, (max(app_received, edge_received) - edge.timestamp).total_seconds()))
    # Incoming requests belong to the edge arrival window when a match exists.
    # Only genuinely unmatched application records add to the edge population.
    return {"joined_app_waf": len(current_app) - len(unmatched_app),
            "app_without_waf_match": len(unmatched_app),
            "waf_without_app_match": len(unmatched_edge),
            "waf_unjoined_allows": len(unjoined_allows) + len(preflights),
            "waf_unjoined_preflights": len(preflights),
            "waf_unjoined_application_allows": len(unjoined_allows),
            "app_waf_scope_mismatches": scope_mismatches,
            "total_incoming_requests": len(current_edge) + len(unmatched_app),
            "matched_ingestion_lag_seconds": lag_summary(pair_lags)}, unmatched_app + unjoined_allows


def source_lag(rows, receipts):
    return lag_summary([max(0, (receipts[(row.gateway_request_id or row.request_id, row.timestamp)]
                               - row.timestamp).total_seconds())
                        for row in rows if (row.gateway_request_id or row.request_id, row.timestamp) in receipts])


def live_preview(app, edge, now, history_end):
    """Observed arrivals only. Never feed provisional display data to Watcher or policy."""
    preview_start = max(history_end, now.replace(second=0, microsecond=0) - timedelta(minutes=1))
    minute = preview_start
    minutes = []
    app = deduplicate(app)
    edge = deduplicate(edge)
    while minute < now:
        end = min(minute + timedelta(minutes=1), now)
        current_app = [row for row in app if minute <= row.timestamp < end]
        current_edge = [row for row in edge if minute <= row.timestamp < end]
        metrics = summarize(current_app, current_edge)
        # Missing deliveries are unknown. Positive counts are lower bounds.
        for key in ("app_requests", "app_4xx", "app_5xx", "login_failures", "cart_added", "checkout_completed", "app_p95_ms", "dependency_p95_ms"):
            if not current_app:
                metrics[key] = None
        for key in ("waf_requests", "waf_allowed", "waf_blocked", "waf_terminated"):
            if not current_edge:
                metrics[key] = None
        if current_app or current_edge:
            minutes.append({"start": minute.isoformat(), "end": end.isoformat(), **metrics})
        minute += timedelta(minutes=1)
    start = now - timedelta(minutes=1)
    recent_app = [row for row in app if start <= row.timestamp < now]
    recent_edge = [row for row in edge if start <= row.timestamp < now]
    return {"window": {"start": start.isoformat(), "end": now.isoformat()},
            "app_requests": len(recent_app) or None, "waf_requests": len(recent_edge) or None,
            "newest_app_at": max((row.timestamp.isoformat() for row in recent_app), default=None),
            "newest_waf_at": max((row.timestamp.isoformat() for row in recent_edge), default=None),
            "minutes": minutes}


def snapshot(table, workload, inventory, *, now=None, ownership_lookup=None, watcher_state=None):
    now = now or datetime.now(timezone.utc)
    watcher_state = watcher_state or {}
    watched_end = datetime.fromisoformat(watcher_state["window_end"]) if watcher_state.get("window_end") else None
    watcher_age = (now - watched_end).total_seconds() if watched_end else None
    watcher_fresh = watcher_age is not None and 0 <= watcher_age <= STALE_SECONDS
    # Stable aligned observations; never disguise a stale Watcher by moving its window forward.
    anchor = watched_end if watched_end and watcher_age >= 0 else now.replace(microsecond=0)
    end = anchor - timedelta(seconds=INGESTION_BUFFER_SECONDS)
    start = end - timedelta(minutes=1)
    history_end = end.replace(second=0, microsecond=0)
    history_start = history_end - timedelta(minutes=workload.window_minutes + 1)
    padding = timedelta(seconds=JOIN_PADDING_SECONDS)
    app, app_quality, app_receipts = read_source(table, workload, "app", start - padding, end + padding)
    edge, edge_quality, edge_receipts = read_source(table, workload, "waf", start - padding, end + padding)
    # Keep settled coverage independent. Reuse the padded read and fetch only
    # the newer tail, or use bounded recent reads if the Watcher is stale.
    preview_start = max(history_end, now.replace(second=0, microsecond=0) - timedelta(minutes=1))
    preview_read_start = min(preview_start, now - timedelta(minutes=1))
    try:
        if watcher_fresh and start - padding <= preview_read_start:
            tail_app, _, _ = read_source(table, workload, "app", end + padding, now)
            tail_edge, _, _ = read_source(table, workload, "waf", end + padding, now)
            preview_app, preview_edge = [*app, *tail_app], [*edge, *tail_edge]
        else:
            preview_app, _, _ = read_source(table, workload, "app", preview_read_start, now)
            preview_edge, _, _ = read_source(table, workload, "waf", preview_read_start, now)
        preview = live_preview(preview_app, preview_edge, now, history_end)
    except (BotoCoreError, ClientError):
        # A failed optional preview must not discard the settled snapshot.
        preview = None
    current_app = deduplicate([row for row in app if start <= row.timestamp < end])
    current_edge = deduplicate([row for row in edge if start <= row.timestamp < end])
    for rows, quality, receipts in ((current_app, app_quality, app_receipts),
                                    (current_edge, edge_quality, edge_receipts)):
        quality["window_normalized"] = len(rows)
        quality["available"] = True
        quality["ingestion_lag_seconds"] = source_lag(rows, receipts)
        latest = max((receipts.get((row.gateway_request_id or row.request_id, row.timestamp))
                      for row in rows if (row.gateway_request_id or row.request_id, row.timestamp) in receipts), default=None)
        quality["latest_ingestion"] = latest.isoformat() if latest else None
    coverage = {"source": "owned_cloudwatch", "collected_at": now.isoformat(), "app": app_quality, "waf": edge_quality,
                "ingestion": "cloudwatch_subscription", "late_events_possible": True,
                "join_padding_seconds": JOIN_PADDING_SECONDS}
    current = aggregate(Window(start, end), workload, current_app, current_edge, coverage)
    historical = read_historical_minutes(table, workload, history_start, history_end, now)
    summary = current.summary
    joined, unmatched = reconcile(current_app, current_edge, app, edge, app_receipts, edge_receipts)
    summary["total_incoming_requests"] = joined.pop("total_incoming_requests")
    summary["request_rate_rps"] = summary["total_incoming_requests"] / 60
    summary["coverage"].update(joined)
    latest_app = max((row.timestamp for row in current_app), default=None)
    latest_waf = max((row.timestamp for row in current_edge), default=None)
    newest = max((value for value in (latest_app, latest_waf) if value), default=None)
    age = max(0, (now - newest).total_seconds()) if newest else None
    complete = all(not (quality["truncated"] or quality["malformed"]) for quality in (app_quality, edge_quality))
    observed = bool(current_app or current_edge)
    idle_end = datetime.fromisoformat(watcher_state["idle_observation_end"]) if watcher_state.get("idle_observation_end") else None
    # The Watcher confirmed two empty minutes [idle_end-90s, idle_end+30s].
    # Accept only an overlapping alignment that fully contains this window.
    idle_confirmed = bool(not observed and complete and watcher_fresh and idle_end
                          and abs((end - idle_end).total_seconds()) <= WATCH_ALIGNMENT_SECONDS
                          and idle_end - timedelta(seconds=90) <= start
                          and end <= idle_end + timedelta(seconds=30))
    mismatches = joined["app_waf_scope_mismatches"]
    missing_ids = any(not row.gateway_request_id for row in current_app + current_edge)
    direct = watcher_state.get("settled_direct_observation") or {}
    direct_gap = False
    direct_incomplete = direct.get("end") == end.isoformat() and direct.get("complete") is False
    gap_stamps = []
    if direct.get("end") == end.isoformat():
        for key, count, oldest_key in (
                ("app", len(current_app), "oldest_app_at"),
                ("blocked_waf", sum(row.waf_disposition == "BLOCK" for row in current_edge), "oldest_blocked_at")):
            if int(direct.get(key, 0)) > count:
                direct_gap = True
                # If some records arrived, the direct count alone cannot identify
                # the missing event. Use the end bound rather than guessing.
                gap_stamps.append(datetime.fromisoformat(direct[oldest_key]) if not count and direct.get(oldest_key) else end)
    idle_confirmed = idle_confirmed and not direct_gap and not direct_incomplete
    has_data = observed or idle_confirmed
    unresolved = bool(unmatched) or direct_gap
    pending = (complete and not mismatches and not missing_ids and unresolved
               and all(0 <= (now - stamp).total_seconds() <= PENDING_INGESTION_SECONDS
                       for stamp in [*(row.timestamp for row in unmatched), *gap_stamps]))
    if not complete or direct_incomplete or mismatches or missing_ids or (unresolved and not pending):
        quality_state, freshness_status = "incomplete", "partial"
    elif pending:
        quality_state, freshness_status = "pending_ingestion", "delayed"
    elif not watcher_fresh:
        quality_state, freshness_status = "unconfirmed", "stale" if watched_end else "missing"
    elif not has_data:
        quality_state, freshness_status = "pending_idle_confirmation", "delayed"
    else:
        quality_state, freshness_status = "complete", "fresh"
    reliable = has_data and quality_state == "complete"
    summary["coverage"].update(idle_confirmed=idle_confirmed, state=quality_state,
                               direct_observation_gap=direct_gap, direct_capture_incomplete=direct_incomplete)
    # Keep event counts visible as observations, but suppress uncertain rates.
    if not reliable:
        for key in ("app_request_rate_rps", "waf_request_rate_rps", "request_rate_rps"):
            summary[key] = None
    if not current_app or not reliable:
        for key in ("app_success_rate", "app_4xx_rate", "app_5xx_rate", "app_error_rate", "app_p95_ms", "dependency_p95_ms"):
            summary[key] = None
    summary["waf_rules"] = waf_activity(current_edge, inventory, ownership_lookup)
    lags = [quality["ingestion_lag_seconds"]["maximum"] for quality in (app_quality, edge_quality)
            if quality["ingestion_lag_seconds"]["maximum"] is not None]
    return {"window": {"start": start.isoformat(), "end": end.isoformat()}, "summary": summary,
            "minutes": historical, "live_preview": preview, "records_written": len(current_app) + len(current_edge),
            "freshness": {"status": freshness_status, "has_data": reliable,
                          "coverage_state": quality_state, "idle_confirmed": idle_confirmed,
                          "settling_buffer_seconds": INGESTION_BUFFER_SECONDS,
                          "collected_at": now.isoformat(), "observation_end": end.isoformat(),
                          "newest_app_log_at": latest_app.isoformat() if latest_app else None,
                          "newest_waf_log_at": latest_waf.isoformat() if latest_waf else None,
                          "age_seconds": age, "lag_seconds": max(lags) if lags else None,
                          "window_seconds": 60, "stale_threshold_seconds": INGESTION_BUFFER_SECONDS + STALE_SECONDS,
                          "baseline_window_minutes": workload.window_minutes}}
