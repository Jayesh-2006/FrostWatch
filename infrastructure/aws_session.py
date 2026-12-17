from dataclasses import dataclass

import boto3
from botocore.exceptions import ClientError

from frostwatch.workload import Workload
from infrastructure.settings import PROFILE, REGION, STACK_NAME, STAGE, TAGS


def session_for(profile: str = PROFILE) -> boto3.Session:
    session = boto3.Session(profile_name=profile)
    if session.region_name != REGION:
        raise ValueError(f"Profile {profile!r} must select {REGION}.")
    return session


def owned_stack(client, *, missing_ok=False):
    try:
        stack = client.describe_stacks(StackName=STACK_NAME)["Stacks"][0]
    except ClientError as error:
        if (missing_ok and error.response["Error"]["Code"] == "ValidationError"
                and "does not exist" in error.response["Error"]["Message"]):
            return None
        raise
    tags = {item["Key"]: item["Value"] for item in stack.get("Tags", [])}
    if any(tags.get(key) != value for key, value in TAGS.items()):
        raise ValueError(f"Stack {STACK_NAME} does not carry the expected Frostwatch ownership tags.")
    return stack


@dataclass(frozen=True)
class Deployment:
    stack_id: str
    outputs: dict[str, str]

    @classmethod
    def load(cls, session: boto3.Session, workload: Workload) -> "Deployment":
        stack = owned_stack(session.client("cloudformation"))
        if stack["StackStatus"] not in {"CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"}:
            raise ValueError(f"Stack cannot accept operator requests in {stack['StackStatus']}.")
        outputs = {item["OutputKey"]: item["OutputValue"] for item in stack["Outputs"]}
        if outputs["WorkloadId"] != workload.workload_id or workload.aws_region != REGION:
            raise ValueError("Workload configuration does not match the deployed stack.")
        api_id = outputs["RestApiId"]
        arn = f"arn:aws:apigateway:{REGION}::/restapis/{api_id}/stages/{STAGE}"
        url = f"https://{api_id}.execute-api.{REGION}.amazonaws.com/{STAGE}/"
        if outputs["ApiStageArn"] != arn or outputs["BaseUrl"].rstrip("/") + "/" != url:
            raise ValueError("Stack API outputs do not identify the expected regional REST stage.")
        return cls(stack["StackId"], outputs)
