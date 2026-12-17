import argparse
import hashlib
import json
from pathlib import Path
from uuid import uuid4

from botocore.exceptions import WaiterError

from frostwatch.workload import Workload
from infrastructure.app_config import read, seed, update
from infrastructure.aws_session import Deployment, owned_stack, session_for
from infrastructure.settings import PROFILE, STACK_NAME, TAGS


def deploy(session, args):
    client = session.client("cloudformation")
    existing = owned_stack(client, missing_ok=True)
    template = json.dumps(json.loads(args.template.read_text(encoding="utf-8")), separators=(",", ":"))
    plan = client.validate_template(TemplateBody=template)
    fields = {entry["ParameterKey"] for entry in plan.get("Parameters", [])}
    if bool(args.artifact_zip) != bool(args.handler):
        raise ValueError("Provide the ZIP path and Lambda handler together.")
    key = None
    if args.artifact_zip:
        deployment = Deployment.load(session, Workload.load())
        owner = deployment.stack_id.split(":")[4]
        artifact = args.artifact_zip.read_bytes()
        key = f"app/{hashlib.sha256(artifact).hexdigest()}.zip"
        session.client("s3").put_object(Bucket=deployment.outputs["AppArtifactBucket"], Key=key,
                                        Body=artifact, ExpectedBucketOwner=owner)
    values = {"AppArtifactKey": key, "AppHandler": args.handler, "AppAllowedOrigins": args.origins,
              "EnableStorefront": args.host_storefront}
    parameters = []
    previous = {item["ParameterKey"] for item in existing.get("Parameters", [])} if existing else set()
    for name, value in values.items():
        if name not in fields:
            raise ValueError(f"Expected CDK template parameter missing: {name}.")
        if value is not None:
            parameters.append({"ParameterKey": name, "ParameterValue": value})
        elif name in previous:
            parameters.append({"ParameterKey": name, "UsePreviousValue": True})
    change = client.create_change_set(
        StackName=STACK_NAME, ChangeSetName=f"frostwatch-{uuid4().hex[:12]}",
        ChangeSetType="UPDATE" if existing else "CREATE", TemplateBody=template, Parameters=parameters,
        Capabilities=["CAPABILITY_IAM"], Tags=[{"Key": key, "Value": value} for key, value in TAGS.items()],
    )["Id"]
    try:
        client.get_waiter("change_set_create_complete").wait(ChangeSetName=change)
    except WaiterError as error:
        reason = client.describe_change_set(ChangeSetName=change).get("StatusReason", "")
        if "didn't contain changes" not in reason and "No updates are to be performed" not in reason:
            raise RuntimeError(reason) from error
        client.delete_change_set(ChangeSetName=change)
        print("Stack already matches the template and parameters.")
        return
    diff = client.describe_change_set(ChangeSetName=change)["Changes"]
    changes = [item["ResourceChange"] for item in diff]
    for resource in changes:
        print(resource["Action"], resource["LogicalResourceId"], resource["ResourceType"],
              resource.get("Replacement", ""))
    if not args.execute:
        print(f"Review the change set in CloudFormation: {change}")
        return
    if any(r["ResourceType"] == "AWS::DynamoDB::Table" and (
            r["Action"] == "Remove" or r.get("Replacement") in {"True", "Conditional"}) for r in changes):
        raise ValueError("The change set would remove or replace a data table. Review it in CloudFormation.")
    client.execute_change_set(ChangeSetName=change)
    waiter = "stack_update_complete" if existing else "stack_create_complete"
    client.get_waiter(waiter).wait(StackName=STACK_NAME)


def empty_artifacts(session, cloudformation, stack_id: str):
    resources = cloudformation.get_paginator("list_stack_resources").paginate(StackName=stack_id)
    buckets = [row["PhysicalResourceId"] for page in resources for row in page["StackResourceSummaries"]
               if row["ResourceType"] == "AWS::S3::Bucket" and row["LogicalResourceId"].startswith("AppArtifacts")
               and row.get("PhysicalResourceId") and row["ResourceStatus"] != "DELETE_COMPLETE"]
    if not buckets:
        return
    if len(buckets) != 1:
        raise ValueError("Expected one stack-managed application artifact bucket.")
    s3 = session.client("s3")
    location = {"Bucket": buckets[0], "ExpectedBucketOwner": stack_id.split(":")[4]}
    for page in s3.get_paginator("list_objects_v2").paginate(**location, Prefix="app/"):
        objects = [{"Key": row["Key"]} for row in page.get("Contents", [])]
        if objects:
            response = s3.delete_objects(**location, Delete={"Objects": objects, "Quiet": True})
            if response.get("Errors"):
                raise ValueError(f"Artifact deletion failed for {len(response['Errors'])} objects.")


def main():
    parser = argparse.ArgumentParser(description="Operate the owned Frostwatch Phase 1 stack.")
    parser.add_argument("--profile", default=PROFILE)
    commands = parser.add_subparsers(dest="command", required=True)
    deploy_cmd = commands.add_parser("deploy")
    deploy_cmd.add_argument("--template", type=Path, default=Path("cdk.out") / f"{STACK_NAME}.template.json")
    deploy_cmd.add_argument("--execute", action="store_true")
    deploy_cmd.add_argument("--artifact-zip", type=Path)
    deploy_cmd.add_argument("--handler")
    deploy_cmd.add_argument("--origins")
    deploy_cmd.add_argument("--host-storefront", choices=["true", "false"])
    destroy_cmd = commands.add_parser("destroy")
    destroy_cmd.add_argument("--confirm", required=True, choices=[STACK_NAME])
    commands.add_parser("outputs")
    commands.add_parser("seed-config")
    commands.add_parser("get-config")
    set_cmd = commands.add_parser("set-config")
    set_cmd.add_argument("--version", required=True, type=int)
    set_cmd.add_argument("--fault-delay-ms", required=True, type=int)
    set_cmd.add_argument("--degraded-mode", required=True, choices=["true", "false"])
    args = parser.parse_args()
    session = session_for(args.profile)
    if args.command == "deploy":
        deploy(session, args)
        return
    if args.command == "destroy":
        client = session.client("cloudformation")
        stack = owned_stack(client, missing_ok=True)
        if stack:
            empty_artifacts(session, client, stack["StackId"])
            client.delete_stack(StackName=stack["StackId"])
            client.get_waiter("stack_delete_complete").wait(StackName=stack["StackId"])
        print(f"{STACK_NAME} is absent.")
        return
    workload = Workload.load()
    outputs = Deployment.load(session, workload).outputs
    if args.command == "outputs":
        print(json.dumps(outputs, indent=2))
        return
    table = session.resource("dynamodb").Table(outputs["ConfigTableName"])
    if args.command == "seed-config":
        config = seed(table, workload.workload_id)
    elif args.command == "get-config":
        config = read(table, workload.workload_id)
    else:
        if outputs["AppMode"] != "demo":
            parser.error("A real demo package is required for fault or degraded-mode changes.")
        config = update(table, workload.workload_id, args.version, args.fault_delay_ms,
                        args.degraded_mode == "true")
    print(json.dumps(config, default=int, indent=2))


if __name__ == "__main__":
    main()
