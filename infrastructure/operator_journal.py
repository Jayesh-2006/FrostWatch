"""Conditional DynamoDB journal for one registered workload."""
from contextlib import contextmanager
from datetime import datetime, timezone
import json
from uuid import uuid4

from boto3.dynamodb.types import TypeDeserializer, TypeSerializer
from botocore.exceptions import ClientError

from frostwatch.policy import canonical


WEEK = 7 * 24 * 60 * 60
INCIDENT_COUNT_REFRESH_SECONDS = 30
_incident_count_cache = {}


class Conflict(ValueError):
    pass


class DynamoJournal:
    def __init__(self, client, table: str, workload_id: str):
        self.client, self.table, self.workload_id = client, table, workload_id
        self.reads = None
        self.writes = None
        self.encoder, self.decoder = TypeSerializer(), TypeDeserializer()

    def encode(self, values):
        return {k: self.encoder.serialize(v) for k, v in values.items()}

    def fields(self, key):
        return {"workload_id": self.workload_id, "record_key": key}

    def read(self, key):
        item = self.client.get_item(TableName=self.table, Key=self.encode(self.fields(key)),
                                    ConsistentRead=True).get("Item", {})
        return {k: self.decoder.deserialize(v) for k, v in item.items()}

    def write(self, operations):
        try:
            self.client.transact_write_items(TransactItems=operations)
        except ClientError as exc:
            if exc.response["Error"]["Code"] in {"TransactionConflictException", "TransactionCanceledException"}:
                reasons = exc.response.get("CancellationReasons", [])
                if not reasons or any(r["Code"] in {"ConditionalCheckFailed", "TransactionConflict"} for r in reasons):
                    raise Conflict("journal_conflict") from None
            raise

    def put(self, key, fields, condition=None, values=None, names=None):
        params = {"TableName": self.table, "Item": self.encode({**self.fields(key), **fields})}
        if condition:
            params["ConditionExpression"] = condition
        if values:
            params["ExpressionAttributeValues"] = self.encode(values)
        if names:
            params["ExpressionAttributeNames"] = names
        return {"Put": params}

    def create(self, key, fields):
        self.write([self.put(key, fields, "attribute_not_exists(record_key)")])

    def set(self, key, fields):
        self.write([self.put(key, fields)])

    @contextmanager
    def lease(self, name, seconds):
        """Serialize worker calls. The lease outlives the Lambda timeout."""
        now = int(datetime.now(timezone.utc).timestamp())
        key = "lease#" + name
        owner = uuid4().hex
        try:
            self.write([self.put(key, {"lease_until": now + seconds, "owner": owner},
                                 "attribute_not_exists(record_key) OR lease_until <= :now", {":now": now})])
        except Conflict:
            yield False
            return
        try:
            yield True
        finally:
            self.write([self.put(key, {"lease_until": 0}, "#owner = :token",
                                 {":token": owner}, {"#owner": "owner"})])

    @contextmanager
    def transaction(self):
        self.reads, self.writes = {}, []
        try:
            yield
            if self.writes:
                self.write(self.writes)
        finally:
            self.reads = self.writes = None

    def load(self, incident_id):
        key = "incident#" + incident_id
        item = self.read(key)
        record = json.loads(item["document"]) if item else None
        if self.reads is not None:
            self.reads[key] = (item.get("revision"), bool(record and record["active"]))
        if record is None:
            raise KeyError(incident_id)
        return record

    def save(self, record):
        if self.writes is None:
            raise RuntimeError("journal_write_outside_transaction")
        incident = record["incident"]
        incident_id = incident["incident_id"]
        key = "incident#" + incident_id
        revision, was_active = self.reads[key]
        fields = {"revision": (revision or 0) + 1, "document": canonical(record),
                  "opened": incident["opened_at"] + "#" + incident_id}
        if not record["active"] and incident["state"] != "PENDING_APPROVAL":
            fields["expires_at"] = int(datetime.now(timezone.utc).timestamp()) + WEEK
        if revision is None:
            self.writes.append(self.put(key, fields, "attribute_not_exists(record_key)"))
        else:
            self.writes.append(self.put(key, fields, "revision = :old", {":old": revision}))
        if record["active"] and not was_active:
            self.writes.append(self.put("active", {"incident_id": incident_id}, "attribute_not_exists(record_key)"))
            # Register the exact approved rule before the WAF mutation. This
            # lets dashboard telemetry attribute delayed logs after rollback.
            proposal = record.get("proposal", {})
            desired = record.get("snapshot", {}).get("desired", {})
            if proposal.get("type") == "waf_rate_limit" and desired.get("Name"):
                self.writes.append(self.put("waf-rule#" + desired["Name"], {
                    "document": canonical({"rule_id": desired["Name"], "rule": desired,
                                           "incident_id": incident_id, "owner": "frostwatch_dynamic",
                                           "scope": proposal["route_group"],
                                           "limit_per_minute": proposal["parameters"]["requests_per_minute"],
                                           "expires_at": record.get("mitigation_expires_at")}),
                    "expires_at": int(datetime.now(timezone.utc).timestamp()) + WEEK,
                }, "attribute_not_exists(record_key)"))
            self.writes.append({"ConditionCheck": {
                "TableName": self.table, "Key": self.encode(self.fields("pause")),
                "ConditionExpression": "attribute_not_exists(record_key) OR paused = :false",
                "ExpressionAttributeValues": self.encode({":false": False}),
            }})
        elif was_active and not record["active"]:
            self.writes.append({"Delete": {
                "TableName": self.table, "Key": self.encode(self.fields("active")),
                "ConditionExpression": "incident_id = :id",
                "ExpressionAttributeValues": self.encode({":id": incident_id}),
            }})

    def observe(self, incident):
        with self.transaction():
            try:
                self.load(incident["incident_id"])
            except KeyError:
                self.save({"incident": incident, "active": False})

    def update_observation(self, incident_id, observation):
        """Update only follow-up evidence, with the same revision guard as responders."""
        for _ in range(3):
            try:
                with self.transaction():
                    record = self.load(incident_id)
                    incident = record["incident"]
                    previous = incident.get("latest_observation", {})
                    latest = previous.get("window", incident["observation_window"])
                    end = observation["window"]["end"]
                    if end > latest["end"] or (end == latest["end"] and observation["settled"]
                                               and previous.get("settled") is False):
                        incident["latest_observation"] = observation
                        self.save(record)
                return True
            except KeyError:
                return False
            except Conflict:
                continue
        raise Conflict("observation_update_conflict")

    def active_incidents(self):
        active = self.read("active").get("incident_id")
        return [active] if active else []

    def recent(self, limit=20):
        rows = self.client.query(TableName=self.table, IndexName="opened",
                                 KeyConditionExpression="workload_id = :workload",
                                 ExpressionAttributeValues=self.encode({":workload": self.workload_id}),
                                 ProjectionExpression="document, expires_at", Limit=limit,
                                 ScanIndexForward=False)["Items"]
        now = int(datetime.now(timezone.utc).timestamp())
        return [json.loads(row["document"]["S"])["incident"] for row in rows
                if int(row.get("expires_at", {}).get("N", now + 1)) > now]

    def totals(self, recent):
        """Count retained incidents across all index pages and read today's call ledger."""
        now = datetime.now(timezone.utc)
        timestamp = int(now.timestamp())
        latest_id = recent[0]["incident_id"] if recent else None
        cache_key = (self.table, self.workload_id)
        cached = _incident_count_cache.get(cache_key)
        if (cached is None or cached["latest_id"] != latest_id
                or timestamp - cached["timestamp"] >= INCIDENT_COUNT_REFRESH_SECONDS):
            params = {
                "TableName": self.table, "IndexName": "opened",
                "KeyConditionExpression": "workload_id = :workload",
                "FilterExpression": "attribute_not_exists(expires_at) OR expires_at > :now",
                "ExpressionAttributeValues": self.encode({":workload": self.workload_id, ":now": timestamp}),
                "Select": "COUNT",
            }
            total = 0
            while True:
                page = self.client.query(**params)
                total += page["Count"]
                if not page.get("LastEvaluatedKey"):
                    break
                params["ExclusiveStartKey"] = page["LastEvaluatedKey"]
            cached = {"latest_id": latest_id, "timestamp": timestamp, "total": total,
                      "counted_at": now.isoformat()}
            _incident_count_cache[cache_key] = cached
        date = now.date().isoformat()
        ledger = self.read("model#" + date)
        return {"total_incidents": cached["total"], "incident_counted_at": cached["counted_at"],
                "bedrock_calls_today": int(ledger.get("model_calls", 0)) + 2 * int(ledger.get("investigations", 0)),
                "bedrock_date_utc": date}

    def paused(self):
        item = self.read("pause")
        return False if not item else item.get("paused") is not False

    def pause(self, paused, actor):
        now = datetime.now(timezone.utc)
        action = {"paused": paused, "actor": actor, "timestamp": now.isoformat()}
        self.write([self.put("pause", action), self.put("audit#" + uuid4().hex,
                   {**action, "expires_at": int(now.timestamp()) + WEEK})])
