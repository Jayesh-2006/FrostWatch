"""Private adapters for the existing owned regional ACL and demo configuration."""

from datetime import datetime, timezone
import re

from botocore.config import Config
from botocore.exceptions import ClientError

from frostwatch.policy import change_path, digest
from frostwatch.response_types import Snapshot, StaleTarget
from frostwatch.sandbox import scope_error
from infrastructure.app_config import read
from infrastructure.aws_session import Deployment
from infrastructure.settings import REGION, STAGE


AWS_CALLS = Config(connect_timeout=3, read_timeout=5, retries={"total_max_attempts": 1})


def _match(field: str, value: str, position: str = "EXACTLY") -> dict:
    return {"ByteMatchStatement": {"FieldToMatch": {field: {}}, "PositionalConstraint": position,
            "SearchString": value, "TextTransformations": [{"Priority": 0, "Type": "NONE"}]}}


class RegionalRateLimit:
    def __init__(self, client, workload, acl_arn: str, stage_arn: str):
        self.client, self.workload = client, workload
        api = re.fullmatch(rf"arn:aws:apigateway:{REGION}::/restapis/[a-z0-9]+/stages/({STAGE})", stage_arn)
        acl = re.fullmatch(rf"arn:aws:wafv2:{REGION}:\d{{12}}:regional/webacl/([\w-]+)/([\w-]+)", acl_arn)
        if not api or not acl or workload.aws_region != REGION:
            raise ValueError("invalid_regional_binding")
        self.stage, self.stage_arn = api[1], stage_arn
        self.locator = {"Name": acl[1], "Id": acl[2], "Scope": "REGIONAL"}
        self.binding = digest([acl_arn, stage_arn, "regional_rate_limit"])
        self.live_binding = acl_arn

    def _read(self) -> tuple[dict, str]:
        acl, token = self._read_acl()
        attached = self.client.get_web_acl_for_resource(ResourceArn=self.stage_arn).get("WebACL", {})
        if attached.get("ARN") != acl["ARN"]:
            raise ValueError("acl_association_changed")
        return acl, token

    def _read_acl(self) -> tuple[dict, str]:
        response = self.client.get_web_acl(**self.locator)
        acl = response["WebACL"]
        if acl["ARN"] != self.live_binding:
            raise ValueError("acl_binding_changed")
        if acl.get("ManagedByFirewallManager") or acl.get("RetrofittedByFirewallManager"):
            raise ValueError("acl_managed_by_firewall_manager")
        return acl, response["LockToken"]

    def _update(self, acl: dict, token: str, rules: list[dict]) -> None:
        # UpdateWebACL replaces the mutable specification. Project via the SDK's
        # request shape so all readable mutable fields survive the rule change.
        members = self.client.meta.service_model.operation_model("UpdateWebACL").input_shape.members
        fields = {key: acl[key] for key in members if key in acl and key not in self.locator}
        self.client.update_web_acl(**self.locator, **{**fields, "Rules": rules}, LockToken=token)

    def snapshot(self, proposal: dict) -> Snapshot:
        if scope_error(self.workload, proposal) or proposal["type"] != "waf_rate_limit":
            raise ValueError("invalid_waf_proposal")
        scope = proposal["route_group"]
        path = change_path(self.workload, scope)
        # WAF URI logs for REST stages can include the stage prefix. The ACL is
        # registered against this stage, so both forms denote this workload route.
        paths = [path, f"/{self.stage}{path}"]
        for group, other in self.workload.routes.items():
            if group != scope and any(p == other or p.startswith(other + "/") or other.startswith(p + "/")
                                      for p in paths):
                raise ValueError("stage_path_overlaps_another_route")
        acl, token = self._read()
        rules = acl.get("Rules", [])
        name = "frostwatch-" + digest(proposal["action_id"])[:32]
        if any(rule["Name"].startswith("frostwatch-") for rule in rules):
            raise ValueError("owned_waf_rule_already_present")
        methods = {"login": "POST", "catalog": "GET"}
        matches = [_match("UriPath", p) for p in paths]
        if scope == "catalog":
            matches.extend(_match("UriPath", p + "/", "STARTS_WITH") for p in paths)
        rule = {
            "Name": name, "Priority": max((rule["Priority"] for rule in rules), default=-1) + 1,
            "Statement": {"RateBasedStatement": {
                "Limit": proposal["parameters"]["requests_per_minute"], "EvaluationWindowSec": 60,
                "AggregateKeyType": "IP", "ScopeDownStatement": {"AndStatement": {"Statements": [
                    _match("Method", methods[scope]), {"OrStatement": {"Statements": matches}},
                ]}},
            }},
            "Action": {"Block": {}},
            "VisibilityConfig": {"CloudWatchMetricsEnabled": True, "MetricName": name, "SampledRequestsEnabled": False},
        }
        return Snapshot(self.binding, digest(token), {"rule": None}, _json_rule(rule))

    def apply(self, snapshot: Snapshot) -> None:
        acl, token = self._read()
        if snapshot.target_version != digest(token):
            raise StaleTarget("waf_lock_token_changed")
        rules = acl.get("Rules", [])
        if any(rule["Name"].startswith("frostwatch-") for rule in rules):
            raise StaleTarget("owned_waf_rule_already_present")
        try:
            self._update(acl, token, [*rules, snapshot.desired])
        except ClientError as exc:
            if _code(exc) == "WAFOptimisticLockException":
                raise StaleTarget("waf_lock_token_changed") from exc
            raise

    def present(self, snapshot: Snapshot) -> bool:
        acl, _ = self._read()
        return any(_json_rule(rule) == snapshot.desired for rule in acl.get("Rules", []))

    def restore(self, snapshot: Snapshot) -> None:
        for _ in range(3):
            # Restore the owned ACL even if the stage association has changed.
            acl, token = self._read_acl()
            rules = acl.get("Rules", [])
            owned = [rule for rule in rules if rule["Name"] == snapshot.desired["Name"]]
            if not owned:
                return
            if len(owned) != 1 or _json_rule(owned[0]) != snapshot.desired:
                raise ValueError("owned_waf_rule_drifted")
            try:
                self._update(acl, token, [rule for rule in rules if rule != owned[0]])
            except ClientError as exc:
                if _code(exc) != "WAFOptimisticLockException":
                    raise
                continue
            confirm, _ = self._read_acl()
            if any(rule["Name"] == owned[0]["Name"] for rule in confirm.get("Rules", [])):
                raise ValueError("waf_restore_unconfirmed")
            return
        raise ValueError("waf_restore_conflicts")


def _json_rule(value):
    # AWS serializes blob search strings as bytes in GetWebACL.
    if isinstance(value, dict):
        return {key: _json_rule(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_json_rule(item) for item in value]
    return value.decode("ascii") if isinstance(value, bytes) else value


def _code(error: ClientError) -> str:
    return error.response["Error"]["Code"]


class CachedReads:
    def __init__(self, table, workload, acl_arn: str, stack_id: str):
        self.table, self.workload = table, workload
        self.live_binding = acl_arn
        self.binding = digest([stack_id, table.name, workload.workload_id, workload.fallback_capability])

    def _read(self) -> dict:
        item = read(self.table, self.workload.workload_id)
        version = item["version"]
        if isinstance(version, bool) or version != int(version) or int(version) < 1:
            raise ValueError("invalid_app_config_version")
        return {"version": int(version), "degraded_mode": item["degraded_mode"],
                "owner": item.get("frostwatch_owner")}

    def snapshot(self, proposal: dict) -> Snapshot:
        if scope_error(self.workload, proposal) or proposal["type"] != "enable_cached_reads":
            raise ValueError("invalid_cache_proposal")
        before = self._read()
        if before["degraded_mode"] is not False or before["owner"] is not None:
            raise ValueError("cached_reads_already_enabled_or_owned")
        desired = {"version": before["version"] + 1, "degraded_mode": True, "owner": digest(proposal["action_id"])}
        return Snapshot(self.binding, str(before["version"]), before, desired)

    def _write(self, previous: dict, enabled: bool, owner: str | None) -> None:
        values = {":expected": previous["version"], ":next": previous["version"] + 1,
                  ":old": previous["degraded_mode"], ":enabled": enabled,
                  ":now": datetime.now(timezone.utc).isoformat()}
        condition = "#version = :expected AND degraded_mode = :old AND "
        update = "SET #version = :next, degraded_mode = :enabled, updated_at = :now"
        if owner is None:
            values[":owner"] = previous["owner"]
            condition += "frostwatch_owner = :owner"
            update += " REMOVE frostwatch_owner"
        else:
            values[":owner"] = owner
            condition += "attribute_not_exists(frostwatch_owner)"
            update += ", frostwatch_owner = :owner"
        self.table.update_item(Key={"workload_id": self.workload.workload_id},
                               ConditionExpression=condition, UpdateExpression=update,
                               ExpressionAttributeNames={"#version": "version"}, ExpressionAttributeValues=values)

    def apply(self, snapshot: Snapshot) -> None:
        try:
            self._write(snapshot.before, True, snapshot.desired["owner"])
        except ClientError as exc:
            if _code(exc) == "ConditionalCheckFailedException":
                raise StaleTarget("app_config_version_changed") from exc
            raise

    def present(self, snapshot: Snapshot) -> bool:
        return self._read() == snapshot.desired

    def restore(self, snapshot: Snapshot) -> None:
        current = self._read()
        if current["degraded_mode"] is snapshot.before["degraded_mode"] and current["owner"] is None:
            return
        if current != snapshot.desired:
            raise ValueError("app_config_drifted")
        self._write(current, snapshot.before["degraded_mode"], None)
        expected = {**snapshot.before, "version": current["version"] + 1}
        if self._read() != expected:
            raise ValueError("app_config_restore_unconfirmed")


def owned_targets(session, workload) -> dict:
    """Resolve target bindings from the owned stack using the private responder session."""
    deployment = Deployment.load(session, workload)
    outputs = deployment.outputs
    if outputs["AppMode"] != "demo":
        raise ValueError("demo_store_binding_required")
    acl = outputs["WebAclArn"]
    return {
        "waf_rate_limit": RegionalRateLimit(session.client("wafv2", config=AWS_CALLS), workload,
                                           acl, outputs["ApiStageArn"]),
        "enable_cached_reads": CachedReads(session.resource("dynamodb", config=AWS_CALLS).Table(
            outputs["ConfigTableName"]), workload, acl, deployment.stack_id),
    }
