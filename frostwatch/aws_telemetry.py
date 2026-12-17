import json
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from secrets import token_bytes

from boto3.dynamodb.types import TypeSerializer

from frostwatch.telemetry import Evidence, Window, aggregate, normalize_app, normalize_waf, parse_message
from frostwatch.workload import Workload


MAX_LOG_ROWS = 2000
MAX_LOG_PAGES = 16


class CloudWatchEvidence:
    def __init__(self, logs, app_log_group: str, waf_log_group: str, web_acl_arn: str, stage: str):
        self.logs = logs
        self.app_log_group = app_log_group
        self.waf_log_group = waf_log_group
        self.web_acl_arn = web_acl_arn
        self.stage = stage

    def query(self, window: Window, workload: Workload, *, replay_keys: bool = False) -> Evidence:
        collected_at = datetime.now(timezone.utc)
        with ThreadPoolExecutor(max_workers=2) as pool:
            app_future = pool.submit(self._read, self.app_log_group, window, workload, "app")
            edge_future = pool.submit(self._read, self.waf_log_group, window, workload, "waf",
                                      token_bytes(32) if replay_keys else None)
            app, app_coverage = app_future.result()
            edge, edge_coverage = edge_future.result()
        return aggregate(window, workload, app, edge, {
            "collected_at": collected_at.isoformat(),
            "app": app_coverage, "waf": edge_coverage,
            "read_limit_per_source": MAX_LOG_ROWS,
            "rate_key_source": "waf_observed_ip" if replay_keys else None,
        })

    def _read(self, log_group: str, window: Window, workload: Workload, source: str,
              replay_secret: bytes | None = None):
        params = {"logGroupName": log_group, "startTime": int(window.start.timestamp() * 1000),
                  "endTime": int(window.end.timestamp() * 1000), "limit": 500}
        rows = []
        read = malformed = ignored = 0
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
                else:
                    normalized = (normalize_app(record, workload) if source == "app" else
                                  normalize_waf(record, workload, self.stage, replay_secret))
                    if normalized is None:
                        malformed += 1
                    else:
                        rows.append(normalized)
            if not token or read >= MAX_LOG_ROWS:
                break
            params.update(nextToken=token, limit=min(500, MAX_LOG_ROWS - read))

        outside = sum(not window.start <= row.timestamp < window.end for row in rows)
        return rows, {
            "log_records_read": read, "normalized": len(rows) - outside, "outside_window": outside,
            "ignored": ignored, "malformed": malformed, "truncated": bool(token),
            "latest_ingestion": (datetime.fromtimestamp(newest_ingestion / 1000, timezone.utc).isoformat()
                                 if newest_ingestion else None),
        }


def persist(dynamodb, table_name: str, workload: Workload, evidence: Evidence) -> int:
    coverage = evidence.summary["coverage"]
    if coverage["app"]["truncated"] or coverage["waf"]["truncated"]:
        raise ValueError("A source reached its read cap. Query a smaller window before persisting it.")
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
                {key: value for key, value in asdict(row).items() if key not in {"edge_time", "edge_rate_key"}}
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
