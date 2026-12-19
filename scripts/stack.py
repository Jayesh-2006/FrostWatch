import argparse
import hashlib
from io import BytesIO
import json
from pathlib import Path
from uuid import uuid4

from boto3.s3.transfer import TransferConfig
from botocore.config import Config
from botocore.exceptions import WaiterError

from frostwatch.workload import Workload
from infrastructure.app_config import read, seed, update
from infrastructure.aws_session import Deployment, owned_stack, session_for
from infrastructure.settings import PROFILE, STACK_NAME, TAGS


def deploy(session, args):
    client = session.client("cloudformation")
    existing = owned_stack(client, missing_ok=True)
    template = json.dumps(json.loads(args.template.read_text(encoding="utf-8")), separators=(",", ":"))
    template_location = {"TemplateBody": template}
    if len(template.encode()) > 51_200:
        if not existing:
            template_location = {"TemplateBody": foundation_template(template)}
        else:
            key = upload(session, existing, "templates", template.encode(), "json")
            bucket = stack_output(existing, "AppArtifactBucket")
            # CloudFormation must be able to fetch the private, TLS-only template.
            # Sign only this object and keep the temporary URL in memory.
            s3 = session.client("s3", config=Config(signature_version="s3v4",
                                                     s3={"addressing_style": "virtual"}))
            template_location = {"TemplateURL": s3.generate_presigned_url(
                "get_object", Params={"Bucket": bucket, "Key": key}, ExpiresIn=900)}
    plan = client.validate_template(**template_location)
    fields = {entry["ParameterKey"] for entry in plan.get("Parameters", [])}
    if bool(args.artifact_zip) != bool(args.handler):
        raise ValueError("Provide the ZIP path and Lambda handler together.")
    if (args.artifact_zip or args.operator_zip) and not existing:
        raise ValueError("Deploy the foundation before uploading Lambda packages.")
    key = upload(session, existing, "app", args.artifact_zip.read_bytes(), "zip") if args.artifact_zip else None
    operator_key = (upload(session, existing, "operator", args.operator_zip.read_bytes(), "zip")
                    if args.operator_zip else None)
    values = {"AppArtifactKey": key, "AppHandler": args.handler, "AppAllowedOrigins": args.origins,
              "EnableStorefront": args.host_storefront, "OperatorArtifactKey": operator_key,
              "OperatorOrigin": args.operator_origin, "OperatorCallbackUrl": args.operator_callback,
              "EnableLiveApply": args.live_apply, "EnableScheduledBedrock": args.scheduled_bedrock,
              "EnableSimulationFault": args.simulation_fault,
              "EnableOperatorHosting": args.host_operator,
              "AnalystStrategy": args.analyst_strategy}
    previous_values = {item["ParameterKey"]: item["ParameterValue"] for item in existing.get("Parameters", [])} if existing else {}
    if all((values.get(flag) or previous_values.get(flag, "false")) == "true"
           for flag in ("EnableLiveApply", "EnableSimulationFault")):
        raise ValueError("Disable live apply before enabling browser-managed dependency fault simulation.")
    parameters = []
    previous = {item["ParameterKey"] for item in existing.get("Parameters", [])} if existing else set()
    for name, value in values.items():
        if name not in fields:
            if value is not None:
                raise ValueError(f"Expected CDK template parameter missing: {name}.")
            continue
        if value is not None:
            parameters.append({"ParameterKey": name, "ParameterValue": value})
        elif name in previous:
            parameters.append({"ParameterKey": name, "UsePreviousValue": True})
    change = client.create_change_set(
        StackName=STACK_NAME, ChangeSetName=f"frostwatch-{uuid4().hex[:12]}",
        ChangeSetType="UPDATE" if existing else "CREATE", **template_location, Parameters=parameters,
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
    changes = change_set_resources(client, change)
    for resource in changes:
        print(resource["Action"], resource["LogicalResourceId"], resource["ResourceType"],
              resource.get("Replacement", ""))
    if not args.execute:
        print(f"Review the change set in CloudFormation: {change}")
        return
    execute_plan(client, change, existing)


def change_set_resources(client, change):
    pages = client.get_paginator("describe_change_set").paginate(ChangeSetName=change, StackName=STACK_NAME)
    return [item["ResourceChange"] for page in pages for item in page["Changes"]]


def execute_plan(client, change, existing):
    plan = client.describe_change_set(ChangeSetName=change, StackName=STACK_NAME)
    if plan["StackName"] != STACK_NAME or plan["ExecutionStatus"] != "AVAILABLE":
        raise ValueError("Expected an available change set for the owned stack.")
    if existing and existing["StackId"] != plan["StackId"]:
        raise ValueError("Change set belongs to a different stack.")
    protected = {"AWS::DynamoDB::Table", "AWS::Amplify::App", "AWS::Amplify::Branch",
                 "AWS::WAFv2::WebACL", "AWS::ApiGateway::RestApi", "AWS::Cognito::UserPool",
                 "AWS::Cognito::UserPoolClient", "AWS::Cognito::UserPoolDomain"}
    if any(row["ResourceType"] in protected and (
            row["Action"] == "Remove" or row.get("Replacement") in {"True", "Conditional"})
           for row in change_set_resources(client, change)):
        raise ValueError("The change set would remove or replace a protected workload resource.")
    client.execute_change_set(ChangeSetName=change)
    waiter = "stack_update_complete" if existing else "stack_create_complete"
    client.get_waiter(waiter).wait(StackName=STACK_NAME)


def foundation_template(template):
    """Create the owned artifact bucket and foundation before adding packaged services."""
    base = json.loads(template)
    for section in ("Resources", "Outputs"):
        base[section] = {key: value for key, value in base[section].items()
                         if value.get("Condition") != "HasOperatorPackage"}
    return json.dumps(base, separators=(",", ":"))


def stack_output(stack, key):
    return next(entry["OutputValue"] for entry in stack["Outputs"] if entry["OutputKey"] == key)


def upload(session, stack, prefix, content, extension):
    bucket = stack_output(stack, "AppArtifactBucket")
    owner = stack["StackId"].split(":")[4]
    key = f"{prefix}/{hashlib.sha256(content).hexdigest()}.{extension}"
    s3 = session.client("s3", config=Config(connect_timeout=5, read_timeout=45,
                                           retries={"total_max_attempts": 2}))
    print(f"Uploading {prefix} artifact ({len(content):,} bytes)", flush=True)
    s3.upload_fileobj(BytesIO(content), bucket, key, ExtraArgs={"ExpectedBucketOwner": owner},
                      Config=TransferConfig(multipart_threshold=8 * 1024 * 1024, multipart_chunksize=8 * 1024 * 1024,
                                            max_concurrency=3, preferred_transfer_client="classic"))
    return key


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
    for prefix in ("app/", "operator/", "templates/"):
        for page in s3.get_paginator("list_objects_v2").paginate(**location, Prefix=prefix):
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
    deploy_cmd.add_argument("--operator-zip", type=Path)
    deploy_cmd.add_argument("--operator-origin")
    deploy_cmd.add_argument("--operator-callback")
    deploy_cmd.add_argument("--live-apply", choices=["true", "false"])
    deploy_cmd.add_argument("--simulation-fault", choices=["true", "false"])
    deploy_cmd.add_argument("--host-operator", choices=["true", "false"])
    deploy_cmd.add_argument("--scheduled-bedrock", choices=["true", "false"])
    deploy_cmd.add_argument("--analyst-strategy", choices=["adaptive", "fixed"])
    execute_cmd = commands.add_parser("execute-plan")
    execute_cmd.add_argument("--change-set", required=True)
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
    if args.command == "execute-plan":
        client = session.client("cloudformation")
        execute_plan(client, args.change_set, owned_stack(client))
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
