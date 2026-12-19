from datetime import datetime, timezone

from botocore.exceptions import ClientError


def read(table, workload_id: str) -> dict:
    return table.get_item(Key={"workload_id": workload_id}, ConsistentRead=True).get("Item", {})


def seed(table, workload_id: str) -> dict:
    item = {"workload_id": workload_id, "version": 1, "fault_delay_ms": 0,
            "degraded_mode": False, "updated_at": datetime.now(timezone.utc).isoformat()}
    try:
        table.put_item(Item=item, ConditionExpression="attribute_not_exists(workload_id)")
    except ClientError as error:
        if error.response["Error"]["Code"] != "ConditionalCheckFailedException":
            raise
        return read(table, workload_id)
    return item


def update(table, workload_id: str, version: int, delay_ms: int, degraded_mode: bool) -> dict:
    if not 0 <= delay_ms <= 1500 or type(degraded_mode) is not bool:
        raise ValueError("Fault delay must be 0–1500 ms and degraded mode must be boolean.")
    return table.update_item(
        Key={"workload_id": workload_id},
        ConditionExpression="#version = :expected AND attribute_not_exists(frostwatch_owner) AND attribute_not_exists(simulation_owner)",
        UpdateExpression="SET #version = :next, fault_delay_ms = :delay, degraded_mode = :degraded, updated_at = :now",
        ExpressionAttributeNames={"#version": "version"},
        ExpressionAttributeValues={":expected": version, ":next": version + 1, ":delay": delay_ms,
                                   ":degraded": degraded_mode, ":now": datetime.now(timezone.utc).isoformat()},
        ReturnValues="ALL_NEW",
    )["Attributes"]
