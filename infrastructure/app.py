import json
import os
from pathlib import Path

from aws_cdk import (
    App, ArnFormat, Aws, CfnCondition, CfnOutput, CfnParameter, Environment, Fn,
    LegacyStackSynthesizer, RemovalPolicy, Stack, Tags, Duration,
    aws_amplify as amplify, aws_apigateway as api, aws_dynamodb as dynamodb, aws_iam as iam,
    aws_lambda as lambda_, aws_logs as logs, aws_s3 as s3, aws_wafv2 as waf,
)

from infrastructure.settings import PERMANENT_PATH_RULE, PERMANENT_RATE_RULE, PREFIX, REGION, STACK_NAME, STAGE, TAGS
from infrastructure.operator_stack import add_operator


ROOT = Path(__file__).resolve().parents[1]
WORKLOAD = json.loads((ROOT / "config/workload.example.json").read_text(encoding="utf-8"))


class Foundation(Stack):
    def __init__(self, scope):
        super().__init__(scope, STACK_NAME, env=Environment(region=REGION),
                         synthesizer=LegacyStackSynthesizer())
        for key, value in TAGS.items():
            Tags.of(self).add(key, value)

        app_table = self.table("AppTable", "app", "pk", sort_key="sk", ttl="ttl_epoch")
        config_table = self.table("ConfigTable", "config", "workload_id")
        telemetry_table = self.table("TelemetryTable", "telemetry", "workload_id",
                                     sort_key="record_key", ttl="expires_at")

        function_name = f"{PREFIX}-app"
        app_logs = self.log_group("AppLogs", f"/aws/lambda/{function_name}")
        waf_logs = self.log_group("WafLogs", f"aws-waf-logs-{PREFIX}")
        role = iam.Role(self, "AppRole", path="/frostwatch/",
                        assumed_by=iam.ServicePrincipal("lambda.amazonaws.com"))
        role.add_to_policy(iam.PolicyStatement(
            actions=["logs:CreateLogStream", "logs:PutLogEvents"], resources=[app_logs.log_group_arn],
        ))
        role.add_to_policy(iam.PolicyStatement(
            actions=["dynamodb:GetItem"], resources=[config_table.table_arn],
        ))
        role.add_to_policy(iam.PolicyStatement(
            actions=["dynamodb:GetItem", "dynamodb:Query", "dynamodb:PutItem",
                     "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:TransactWriteItems",
                     "dynamodb:BatchGetItem", "dynamodb:BatchWriteItem"],
            resources=[app_table.table_arn],
        ))

        bucket = s3.Bucket(self, "AppArtifacts", block_public_access=s3.BlockPublicAccess.BLOCK_ALL,
                           encryption=s3.BucketEncryption.S3_MANAGED, enforce_ssl=True,
                           removal_policy=RemovalPolicy.DESTROY)
        key = CfnParameter(self, "AppArtifactKey", default="", type="String")
        handler = CfnParameter(self, "AppHandler", default="", type="String")
        origins = CfnParameter(self, "AppAllowedOrigins", default="http://localhost:5173", type="String")
        hosting = CfnParameter(self, "EnableStorefront", default="false", type="String", allowed_values=["true", "false"])
        use_package = CfnCondition(self, "UseDemoPackage", expression=Fn.condition_not(
            Fn.condition_equals(key.value_as_string, ""),
        ))
        host_storefront = CfnCondition(self, "HostStorefront", expression=Fn.condition_and(
            Fn.condition_equals(hosting.value_as_string, "true"), use_package,
        ))
        storefront = amplify.CfnApp(self, "Storefront", name=f"{PREFIX}-storefront", platform="WEB",
                                    enable_branch_auto_deletion=False)
        storefront.cfn_options.condition = host_storefront
        branch = amplify.CfnBranch(self, "StorefrontBranch", app_id=storefront.attr_app_id,
                                   branch_name=STAGE, stage="DEVELOPMENT", enable_auto_build=False)
        branch.cfn_options.condition = host_storefront
        storefront_url = f"https://{STAGE}.{storefront.attr_default_domain}"
        cors_origins = Fn.condition_if(host_storefront.logical_id,
                                       Fn.join(",", [origins.value_as_string, storefront_url]),
                                       origins.value_as_string).to_string()
        inline_code = (ROOT / "infrastructure/placeholder.py").read_text(encoding="utf-8")
        function = lambda_.Function(
            self, "WorkloadFunction", function_name=function_name, role=role,
            runtime=lambda_.Runtime.PYTHON_3_12, handler="index.handler",
            code=lambda_.Code.from_inline(inline_code), log_group=app_logs,
            memory_size=256, timeout=Duration.seconds(8),
            environment={"WORKLOAD_ID": WORKLOAD["workload_id"], "APP_TABLE_NAME": app_table.table_name,
                         "APP_CONFIG_TABLE_NAME": config_table.table_name,
                         "CORS_ALLOWED_ORIGINS": cors_origins,
                         "ALLOW_DEMO_CLIENT_ID_HEADER": "true", "MAX_FAULT_DELAY_MS": "1500"},
        )
        function.node.default_child.add_override("Properties.Code", Fn.condition_if(
            use_package.logical_id, {"S3Bucket": bucket.bucket_name, "S3Key": key.value_as_string},
            {"ZipFile": inline_code},
        ))
        function.node.default_child.add_override("Properties.Handler", Fn.condition_if(
            use_package.logical_id, handler.value_as_string, "index.handler",
        ))

        rest = api.RestApi(
            self, "WorkloadApi", rest_api_name=PREFIX, endpoint_types=[api.EndpointType.REGIONAL],
            cloud_watch_role=False, deploy_options=api.StageOptions(
                stage_name=STAGE, throttling_rate_limit=5, throttling_burst_limit=10,
            ),
        )
        integration = api.LambdaIntegration(function)
        for group, path in WORKLOAD["routes"].items():
            resource = rest.root.resource_for_path(path)
            resource.add_method("GET" if group in {"health", "catalog"} else "POST", integration)
            resource.add_method("OPTIONS", integration)
            if group == "catalog":
                detail = resource.add_resource("{id}")
                detail.add_method("GET", integration)
                detail.add_method("OPTIONS", integration)
            elif group == "cart":
                resource.add_method("GET", integration)
                resource.add_method("DELETE", integration)
                line = resource.add_resource("{id}")
                line.add_method("DELETE", integration)
                line.add_method("OPTIONS", integration)

        visibility = waf.CfnWebACL.VisibilityConfigProperty(
            cloud_watch_metrics_enabled=True, metric_name=PREFIX, sampled_requests_enabled=False,
        )
        private_headers = ("authorization", "cookie", "x-api-key", "referer", "x-demo-client-id",
                           "x-dev-control-token", "x-request-id")
        acl = waf.CfnWebACL(
            self, "WebAcl", name=PREFIX, scope="REGIONAL", default_action={"allow": {}},
            rules=[waf.CfnWebACL.RuleProperty(
                name=PERMANENT_RATE_RULE, priority=0, action={"count": {}},
                statement=waf.CfnWebACL.StatementProperty(rate_based_statement=waf.CfnWebACL.RateBasedStatementProperty(
                    aggregate_key_type="IP", limit=1000, evaluation_window_sec=60)),
                visibility_config=waf.CfnWebACL.VisibilityConfigProperty(
                    cloud_watch_metrics_enabled=True, metric_name=PERMANENT_RATE_RULE, sampled_requests_enabled=False),
            ), waf.CfnWebACL.RuleProperty(
                name=PERMANENT_PATH_RULE, priority=1, action={"count": {}},
                statement=waf.CfnWebACL.StatementProperty(byte_match_statement=waf.CfnWebACL.ByteMatchStatementProperty(
                    field_to_match=waf.CfnWebACL.FieldToMatchProperty(uri_path={}), positional_constraint="CONTAINS",
                    search_string="../", text_transformations=[waf.CfnWebACL.TextTransformationProperty(
                        priority=0, type="URL_DECODE")])),
                visibility_config=waf.CfnWebACL.VisibilityConfigProperty(
                    cloud_watch_metrics_enabled=True, metric_name=PERMANENT_PATH_RULE, sampled_requests_enabled=False),
            )],
            visibility_config=visibility, data_protection_config=waf.CfnWebACL.DataProtectionConfigProperty(
                data_protections=[
                    waf.CfnWebACL.DataProtectProperty(action="SUBSTITUTION", field=waf.CfnWebACL.FieldToProtectProperty(
                        field_type="SINGLE_HEADER", field_keys=list(private_headers),
                    )),
                    waf.CfnWebACL.DataProtectProperty(action="SUBSTITUTION", field=waf.CfnWebACL.FieldToProtectProperty(
                        field_type="QUERY_STRING",
                    )),
                ],
            ),
        )
        ip_set = waf.CfnIPSet(self, "IpSet", name=f"{PREFIX}-ipv4", scope="REGIONAL",
                              ip_address_version="IPV4", addresses=[])
        stage_arn = f"arn:{Aws.PARTITION}:apigateway:{Aws.REGION}::/restapis/{rest.rest_api_id}/stages/{STAGE}"
        association = waf.CfnWebACLAssociation(self, "WebAclAssociation", resource_arn=stage_arn,
                                               web_acl_arn=acl.attr_arn)
        association.node.add_dependency(rest.deployment_stage)
        waf.CfnLoggingConfiguration(
            self, "WafLogging", resource_arn=acl.attr_arn,
            log_destination_configs=[self.format_arn(service="logs", resource="log-group",
                                     resource_name=waf_logs.log_group_name, arn_format=ArnFormat.COLON_RESOURCE_NAME)],
            redacted_fields=[waf.CfnLoggingConfiguration.FieldToMatchProperty(
                single_header={"Name": name},
            ) for name in private_headers],
        )

        outputs = {
            "WorkloadId": WORKLOAD["workload_id"], "BaseUrl": rest.url,
            "RestApiId": rest.rest_api_id, "ApiStage": STAGE, "ApiStageArn": stage_arn,
            "AppMode": Fn.condition_if(use_package.logical_id, "demo", "placeholder").to_string(),
            "AppFunctionArn": function.function_arn, "AppLogGroup": app_logs.log_group_name,
            "WafLogGroup": waf_logs.log_group_name, "WebAclArn": acl.attr_arn,
            "WebAclId": acl.attr_id, "WebAclName": PREFIX, "IpSetArn": ip_set.attr_arn,
            "AppTableName": app_table.table_name, "ConfigTableName": config_table.table_name,
            "TelemetryTableName": telemetry_table.table_name, "AppArtifactBucket": bucket.bucket_name,
        }
        for name, value in outputs.items():
            CfnOutput(self, name, value=value)
        CfnOutput(self, "StorefrontAppId", value=storefront.attr_app_id, condition=host_storefront)
        CfnOutput(self, "StorefrontUrl", value=storefront_url, condition=host_storefront)
        add_operator(self, bucket=bucket, config_table=config_table, telemetry_table=telemetry_table,
                     app=function, rest=rest, stage_arn=stage_arn, acl=acl, app_logs=app_logs, waf_logs=waf_logs,
                     app_mode=outputs["AppMode"])

    def table(self, logical_id, suffix, partition_key, *, sort_key=None, ttl=None):
        return dynamodb.Table(
            self, logical_id, table_name=f"{PREFIX}-{suffix}",
            partition_key=dynamodb.Attribute(name=partition_key, type=dynamodb.AttributeType.STRING),
            sort_key=dynamodb.Attribute(name=sort_key, type=dynamodb.AttributeType.STRING) if sort_key else None,
            billing_mode=dynamodb.BillingMode.PAY_PER_REQUEST, removal_policy=RemovalPolicy.DESTROY,
            time_to_live_attribute=ttl,
        )

    def log_group(self, logical_id, name):
        return logs.LogGroup(self, logical_id, log_group_name=name, retention=logs.RetentionDays.ONE_DAY,
                             removal_policy=RemovalPolicy.DESTROY)


def main():
    app = App(outdir=os.environ.get("CDK_OUTDIR", str(ROOT / "cdk.out")), analytics_reporting=False)
    Foundation(app)
    app.synth()


if __name__ == "__main__":
    main()
