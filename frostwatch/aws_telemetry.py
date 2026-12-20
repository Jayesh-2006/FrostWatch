import json
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from secrets import token_bytes

from boto3.dynamodb.types import TypeSerializer

from frostwatch.policy import digest
from frostwatch.telemetry import MAX_LOG_ROWS, Evidence, Window, aggregate, normalize_app, normalize_waf, parse_message
from frostwatch.verification import Measurements
from frostwatch.workload import Workload


MAX_LOG_PAGES = 16


class CloudWatchEvidence:
    def __init__(self, logs, app_log_group: str, waf_log_group: str, web_acl_arn: str, stage: str,
                 rest_api_id: str | None = None):
        self.logs = logs
        self.app_log_group = app_log_group
        self.waf_log_group = waf_log_group
        self.web_acl_arn = web_acl_arn
        self.stage = stage
        self.waf_source_id = f"{web_acl_arn.split(':')[4]}:{rest_api_id}:{stage}" if rest_api_id else None

    def query(self, window: Window, workload: Workload, *, replay_keys: bool = False) -> Evidence:
        collected_at = datetime.now(timezone.utc)
        with ThreadPoolExecutor(max_workers=2) as pool:
            app_future = pool.submit(self._read, self.app_log_group, window, workload, "app")
            edge_future = pool.submit(self._read, self.waf_log_group, window, workload, "waf",
                                      token_bytes(32) if replay_keys else None)
            app, app_coverage = app_future.result()
            edge, edge_coverage = edge_future.result()
        return aggregate(window, workload, app, edge, {
            "source": "owned_cloudwatch" if replay_keys and self.waf_source_id else "cloudwatch_capture",
            "acl_binding": digest(self.web_acl_arn),
            "collected_at": collected_at.isoformat(),
            "app": app_coverage, "waf": edge_coverage,
            "read_limit_per_source": MAX_LOG_ROWS,
            "rate_key_source": "waf_observed_ip" if replay_keys else None,
        }, retain_replay=replay_keys)

    def _read(self, log_group: str, window: Window, workload: Workload, source: str,
              replay_secret: bytes | None = None, *, owned_rule: str | None = None):
        params = {"logGroupName": log_group, "startTime": int(window.start.timestamp() * 1000),
                  "endTime": int(window.end.timestamp() * 1000), "limit": 500}
        # Lambda platform START/END/REPORT and diagnostic lines are not request
        # evidence. Filter them at source so they cannot exhaust the request cap.
        if source == "app":
            params["filterPattern"] = '{ $.event_type = "request" }'
        rows = []
        read = malformed = ignored = 0
        owned_blocks = set()
        newest_ingestion = 0
        token = None
        for _ in range(MAX_LOG_PAGES):
            page = self.logs.filter_log_events(**params)
            token = page.get("nextToken")
            for entry in page.get("events", []):
                read += 1
                newest_ingestion = max(newest_ingestion, entry.get("ingestionTime", 0))
                record = parse_message(entry.get("message", ""))
                if source == "app" and record.get("event_type") != "request":
                    ignored += 1
                elif source == "waf" and record.get("webaclId") != self.web_acl_arn:
                    ignored += 1
                elif (source == "waf" and self.waf_source_id is not None
                      and (record.get("httpSourceName") != "APIGW" or record.get("httpSourceId") != self.waf_source_id)):
                    malformed += 1
                else:
                    normalized = (normalize_app(record, workload) if source == "app" else
                                  normalize_waf(record, workload, self.stage, replay_secret))
                    if normalized is None:
                        malformed += 1
                    else:
                        rows.append(normalized)
                        if (source == "waf" and owned_rule is not None
                                and record.get("terminatingRuleId") == owned_rule
                                and normalized.waf_disposition == "BLOCK"
                                and window.start <= normalized.timestamp < window.end
                                and normalized.gateway_request_id is not None):
                            owned_blocks.add(normalized.gateway_request_id)
            if not token or read >= MAX_LOG_ROWS:
                break
            params.update(nextToken=token, limit=min(500, MAX_LOG_ROWS - read))

        outside = sum(not window.start <= row.timestamp < window.end for row in rows)
        quality = {
            "log_records_read": read, "normalized": len(rows) - outside, "outside_window": outside,
            "ignored": ignored, "malformed": malformed, "truncated": bool(token),
            "latest_ingestion": (datetime.fromtimestamp(newest_ingestion / 1000, timezone.utc).isoformat()
                                 if newest_ingestion else None),
        }
        if owned_rule is not None:
            quality["owned_rule_blocks"] = len(owned_blocks)
        return rows, quality

    def measure(self, window: Window, workload: Workload, *, scope: str, target_binding: str,
                owned_rule: str | None = None, cache_max_age_seconds: int = 0,
                shopper_probes: int = 0, successful_shopper_probes: int = 0) -> Measurements:
        """Read a complete minute and join externally run controlled-probe counts."""
        if (window.end - window.start != timedelta(minutes=1) or scope not in {"login", "catalog"}
                or self.waf_source_id is None):
            raise ValueError("verification_requires_one_scoped_minute")
        app, app_quality = self._read(self.app_log_group, window, workload, "app")
        edge, edge_quality = self._read(self.waf_log_group, window, workload, "waf", owned_rule=owned_rule)
        metrics = aggregate(window, workload, app, edge, {}).minutes[0]
        scoped = metrics["routes"].get(scope, {})
        suspicious = scoped.get("login_failures" if scope == "login" else "rapid_repeat_requests")
        if scope == "catalog" and not scoped.get("app_requests_with_client"):
            suspicious = None
        cached = {row.gateway_request_id or row.request_id for row in app if row.route_group == scope
                  and cache_max_age_seconds > 0 and row.method == "GET" and row.degraded_mode
                  and row.cache_age_seconds is not None
                  and 0 <= row.cache_age_seconds <= cache_max_age_seconds and 200 <= row.status < 300
                  and window.start <= row.timestamp < window.end}
        now = datetime.now(timezone.utc)
        complete = (now >= window.end + timedelta(seconds=60)
                    and all(not (quality["truncated"] or quality["malformed"]) for quality in (app_quality, edge_quality)))
        return Measurements(
            window.start.isoformat(), window.end.isoformat(), now.isoformat(), "owned_cloudwatch", target_binding,
            complete, scoped.get("app_requests", 0), metrics["app_requests"], metrics["app_5xx"],
            suspicious, edge_quality.get("owned_rule_blocks", 0), len(cached - {None}),
            scoped.get("app_p95_ms") if scoped.get("app_latency_n", 0) >= 5 else None,
            shopper_probes, successful_shopper_probes, scope, owned_rule,
        )


def persist(dynamodb, table_name: str, workload: Workload, evidence: Evidence) -> int:
    coverage = evidence.summary["coverage"]
    if coverage["app"]["truncated"] or coverage["waf"]["truncated"]:
        raise ValueError("A source reached its read cap. Query a smaller window before persisting it.")
    if any(datetime.fromisoformat(minute["start"]).second or datetime.fromisoformat(minute["start"]).microsecond
           for minute in evidence.minutes):
        raise ValueError("Historical persistence requires whole-minute buckets.")
    serializer = TypeSerializer()
    stored = []
    now = datetime.now(timezone.utc).timestamp()
    collected = coverage["collected_at"]
    for minute in evidence.minutes:
        start = datetime.fromisoformat(minute["start"])
        end_epoch = (start + timedelta(minutes=1)).timestamp()
        for kind, ttl, data in (
            ("aggregate", workload.aggregate_ttl_seconds, {"metrics": minute, "coverage": coverage}),
            ("sample", workload.sample_ttl_seconds, {"events": [
                {key: value for key, value in asdict(row).items()
                 if key not in {"edge_time", "edge_rate_key", "rate_scope"}}
                for row in evidence.samples[start]
            ]}),
        ):
            expires = int(end_epoch + ttl)
            if expires <= now:
                continue
            item = {"workload_id": workload.workload_id, "record_key": f"{kind}#{minute['start']}",
                    "expires_at": expires, "collected_at": collected, **data}
            serializable = json.loads(json.dumps(item, default=datetime.isoformat), parse_float=Decimal)
            stored.append({"Put": {"TableName": table_name,
                                   "Item": {key: serializer.serialize(value) for key, value in serializable.items()},
                                   "ConditionExpression": "attribute_not_exists(collected_at) OR collected_at <= :now",
                                   "ExpressionAttributeValues": {":now": {"S": collected}}}})
    if stored:
        dynamodb.transact_write_items(TransactItems=stored)
    return len(stored)
