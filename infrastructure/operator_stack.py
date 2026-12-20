"""Operator services attached to the existing owned workload stack."""
from aws_cdk import (
    ArnFormat, Aws, CfnCondition, CfnOutput, CfnParameter, Duration, Fn, RemovalPolicy,
    aws_amplify as amplify, aws_apigateway as api, aws_cognito as cognito, aws_dynamodb as dynamodb,
    aws_events as events, aws_events_targets as event_targets, aws_iam as iam,
    aws_lambda as lambda_, aws_logs as logs, aws_logs_destinations as log_destinations, aws_stepfunctions as sfn,
)

from infrastructure.settings import PREFIX


def workflow_definition(worker):
    invoke = f"arn:{Aws.PARTITION}:states:::lambda:invoke"

    def call(operation, end=False):
        state = {"Type": "Task", "Resource": invoke,
                 "Parameters": {"FunctionName": worker.function_arn,
                                "Payload": {"operation": operation, "incident_id.$": "$.incident_id"}},
                 "Retry": [{"ErrorEquals": ["WorkerBusy", "Lambda.TooManyRequestsException", "Lambda.ServiceException"],
                            "IntervalSeconds": 3, "BackoffRate": 2, "MaxAttempts": 5}]}
        if end:
            state["End"] = True
        else:
            state.update(ResultSelector={"state.$": "$.Payload.state"}, ResultPath="$.work", Next="Continue?")
        return state

    return {"StartAt": "Wait for operator", "TimeoutSeconds": 1200, "States": {
        "Wait for operator": {
            "Type": "Task", "Resource": invoke + ".waitForTaskToken", "TimeoutSeconds": 200,
            "Parameters": {"FunctionName": worker.function_arn, "Payload": {
                "operation": "await", "incident_id.$": "$.incident_id", "token.$": "$$.Task.Token",
            }},
            "Retry": [{"ErrorEquals": ["WorkerBusy", "Lambda.TooManyRequestsException", "Lambda.ServiceException"],
                       "IntervalSeconds": 3, "BackoffRate": 2, "MaxAttempts": 5}],
            "ResultPath": "$.approval", "Next": "Approved?",
            "Catch": [{"ErrorEquals": ["States.ALL"], "ResultPath": "$.error", "Next": "Expire"}],
        },
        "Approved?": {"Type": "Choice", "Choices": [
            {"Variable": "$.approval.decision", "StringEquals": "approved", "Next": "Advance"},
        ], "Default": "Done"},
        "Advance": call("advance"),
        "Expire": call("expire", end=True),
        "Continue?": {"Type": "Choice", "Choices": [
            {"Variable": "$.work.state", "StringEquals": state, "Next": "Wait"}
            for state in ("VERIFYING", "APPLYING", "ROLLING_BACK", "PENDING_APPROVAL")
        ], "Default": "Done"},
        "Wait": {"Type": "Wait", "Seconds": 15, "Next": "Advance"},
        "Done": {"Type": "Succeed"},
    }}


def watcher_schedule_definition(watcher):
    """Four independently paced calls per minute; the journal lease prevents overlap."""
    branches = []
    for offset in (0, 15, 30, 45):
        evaluate = f"Evaluate at {offset}s"
        fail = f"Failed evaluation at {offset}s"
        wait = f"Wait {offset}s"
        task = {"Type": "Task", "Resource": f"arn:{Aws.PARTITION}:states:::lambda:invoke",
                "Parameters": {"FunctionName": watcher.function_arn, "Payload": {"time.$": "$.time", "offset": offset}},
                "OutputPath": "$.Payload", "End": True,
                "Catch": [{"ErrorEquals": ["States.ALL"], "ResultPath": "$.failure", "Next": fail}]}
        states = {evaluate: task, fail: {"Type": "Fail", "ErrorPath": "$.failure.Error", "CausePath": "$.failure.Cause"}}
        if offset:
            states[wait] = {"Type": "Wait", "Seconds": offset, "Next": evaluate}
        branches.append({"StartAt": wait if offset else evaluate, "States": states})
    return {"StartAt": "Quarter-minute evaluations", "TimeoutSeconds": 140,
            "States": {"Quarter-minute evaluations": {"Type": "Parallel", "Branches": branches, "End": True}}}


def add_operator(stack, *, bucket, config_table, telemetry_table, app, rest, stage_arn, acl, app_logs, waf_logs, app_mode):
    key = CfnParameter(stack, "OperatorArtifactKey", default="", allowed_pattern=r"(operator/[a-f0-9]{64}\.zip)?")
    origin = CfnParameter(stack, "OperatorOrigin", default="http://localhost:5174",
                          allowed_pattern=r"https://[a-zA-Z0-9.-]+(:[0-9]+)?|http://localhost:[0-9]+")
    callback = CfnParameter(stack, "OperatorCallbackUrl", default="http://localhost:5174/",
                            allowed_pattern=r"(https://[a-zA-Z0-9.-]+(:[0-9]+)?|http://localhost:[0-9]+)/[^\s#]*")
    live = CfnParameter(stack, "EnableLiveApply", default="false", allowed_values=["true", "false"])
    fault = CfnParameter(stack, "EnableSimulationFault", default="false", allowed_values=["true", "false"])
    bedrock = CfnParameter(stack, "EnableScheduledBedrock", default="true", allowed_values=["true", "false"])
    strategy = CfnParameter(stack, "AnalystStrategy", default="adaptive", allowed_values=["adaptive", "fixed"])
    enabled = CfnCondition(stack, "HasOperatorPackage",
                           expression=Fn.condition_not(Fn.condition_equals(key.value_as_string, "")))
    host = CfnParameter(stack, "EnableOperatorHosting", default="false", allowed_values=["true", "false"])
    hosted = CfnCondition(stack, "HostOperatorDashboard", expression=Fn.condition_and(
        enabled, Fn.condition_equals(host.value_as_string, "true")))
    hosting_app = amplify.CfnApp(stack, "OperatorDashboard", name=f"{PREFIX}-dashboard", platform="WEB")
    hosting_app.cfn_options.condition = hosted
    branch = amplify.CfnBranch(stack, "OperatorDashboardBranch", app_id=hosting_app.attr_app_id,
                              branch_name="operator", enable_auto_build=False)
    branch.cfn_options.condition = hosted
    hosted_origin = f"https://operator.{hosting_app.attr_default_domain}"
    selected_origin = Fn.condition_if(hosted.logical_id, hosted_origin, origin.value_as_string).to_string()
    selected_callback = Fn.condition_if(hosted.logical_id, hosted_origin + "/", callback.value_as_string).to_string()
    CfnOutput(stack, "OperatorDashboardAppId", value=hosting_app.attr_app_id, condition=hosted)
    CfnOutput(stack, "OperatorDashboardUrl", value=hosted_origin, condition=hosted)
    existing = set(stack.node.children)
    journal = stack.table("IncidentJournal", "journal", "workload_id", sort_key="record_key", ttl="expires_at")
    journal.add_global_secondary_index(index_name="opened",
                                       partition_key=dynamodb.Attribute(name="workload_id",
                                                                        type=dynamodb.AttributeType.STRING),
                                       sort_key=dynamodb.Attribute(name="opened", type=dynamodb.AttributeType.STRING))
    pool = cognito.UserPool(stack, "OperatorPool", self_sign_up_enabled=False, sign_in_aliases=cognito.SignInAliases(
        username=True), password_policy=cognito.PasswordPolicy(min_length=14),
        account_recovery=cognito.AccountRecovery.NONE, removal_policy=RemovalPolicy.DESTROY)
    domain = pool.add_domain("Domain", cognito_domain=cognito.CognitoDomainOptions(
        domain_prefix=f"{PREFIX}-{Aws.ACCOUNT_ID}"))
    scopes = [cognito.OAuthScope.OPENID, cognito.OAuthScope.COGNITO_ADMIN]
    login_client = pool.add_client("Browser", generate_secret=False, prevent_user_existence_errors=True,
                                   auth_flows=cognito.AuthFlow(admin_user_password=True),
                                   access_token_validity=Duration.minutes(15),
                                   id_token_validity=Duration.minutes(15),
                                   refresh_token_validity=Duration.hours(1),
                                   o_auth=cognito.OAuthSettings(
                                       flows=cognito.OAuthFlows(authorization_code_grant=True),
                                       scopes=scopes, callback_urls=[selected_callback],
                                       logout_urls=[selected_callback]))
    for group in ("readers", "operators"):
        cognito.CfnUserPoolGroup(stack, group.capitalize(), group_name=group, user_pool_id=pool.user_pool_id)

    issuer = f"https://cognito-idp.{Aws.REGION}.{Aws.URL_SUFFIX}/{pool.user_pool_id}"
    execution_name = f"{PREFIX}-response"
    workflow_arn = stack.format_arn(service="states", resource="stateMachine", resource_name=execution_name,
                                   arn_format=ArnFormat.COLON_RESOURCE_NAME)
    common = {"JOURNAL_TABLE": journal.table_name, "LIVE_APPLY": live.value_as_string}
    runtime = {**common, "WORKLOAD_ACL": acl.attr_arn, "WORKLOAD_STAGE": stage_arn,
               "WORKLOAD_API_ID": rest.rest_api_id, "WORKLOAD_URL": rest.url, "CONFIG_TABLE": config_table.table_name,
               "APP_ARN": app.function_arn, "APP_LOG_GROUP": app_logs.log_group_name,
               "WAF_LOG_GROUP": waf_logs.log_group_name, "DEPLOYMENT_ID": Aws.STACK_ID,
               "TELEMETRY_TABLE": telemetry_table.table_name}

    def policy(role, actions, resources, **options):
        role.add_to_policy(iam.PolicyStatement(actions=actions, resources=resources, **options))

    def function(name, entrypoint, environment, memory, timeout):
        physical = f"{PREFIX}-{name.lower()}"
        log_group = stack.log_group(name + "Logs", f"/aws/lambda/{physical}")
        role = iam.Role(stack, name + "Role", path="/frostwatch/",
                        assumed_by=iam.ServicePrincipal("lambda.amazonaws.com"))
        policy(role, ["logs:CreateLogStream", "logs:PutLogEvents"], [log_group.log_group_arn])
        worker = lambda_.Function(stack, name, function_name=physical, role=role, log_group=log_group,
                                  runtime=lambda_.Runtime.PYTHON_3_12, code=lambda_.Code.from_bucket(
                                      bucket, key.value_as_string), handler=entrypoint, timeout=Duration.seconds(timeout),
                                  memory_size=memory,
                                  environment=environment)
        return worker, role

    operator, operator_role = function("Operator", "infrastructure.operator_api.handler",
                                       {**common, "OPERATOR_ORIGIN": selected_origin,
                                        "TELEMETRY_TABLE": telemetry_table.table_name,
                                        "SIMULATION_FAULT_ENABLED": fault.value_as_string,
                                        "OPERATOR_CLIENT_ID": login_client.user_pool_client_id,
                                        "OPERATOR_ISSUER": issuer}, 256, 8)
    watcher, watcher_role = function("Watcher", "infrastructure.operator_runtime.watcher",
                                     {**runtime, "BEDROCK_ENABLED": bedrock.value_as_string,
                                      "ANALYST_STRATEGY": strategy.value_as_string}, 512, 85)
    worker, worker_role = function("Responder", "infrastructure.operator_runtime.responder",
                                    {**runtime, "WORKFLOW_ARN": workflow_arn}, 512, 55)
    simulator, simulator_role = function("Simulator", "infrastructure.simulation_api.worker",
        {**common, "WORKLOAD_URL": rest.url, "WORKLOAD_APP_MODE": app_mode, "CONFIG_TABLE": config_table.table_name,
         "SIMULATION_FAULT_ENABLED": fault.value_as_string}, 256, 420)
    operator.add_environment("SIMULATOR_NAME", simulator.function_name)
    policy(operator_role, ["lambda:InvokeFunction"], [simulator.function_arn])
    ingest, ingest_role = function("TelemetryIngest", "infrastructure.live_telemetry.ingest",
                                    {"TELEMETRY_TABLE": telemetry_table.table_name, "WORKLOAD_ACCOUNT": Aws.ACCOUNT_ID,
                                     "WORKLOAD_ACL": acl.attr_arn, "WORKLOAD_API_ID": rest.rest_api_id,
                                     "APP_LOG_GROUP": app_logs.log_group_name, "WAF_LOG_GROUP": waf_logs.log_group_name}, 256, 30)
    policy(ingest_role, ["dynamodb:BatchWriteItem"], [telemetry_table.table_arn])
    logs.SubscriptionFilter(stack, "AppTelemetrySubscription", log_group=app_logs,
                                                destination=log_destinations.LambdaDestination(ingest),
                                                filter_pattern=logs.FilterPattern.literal('{ $.event_type = "request" }'))
    logs.SubscriptionFilter(stack, "WafTelemetrySubscription", log_group=waf_logs,
                                                destination=log_destinations.LambdaDestination(ingest),
                                                filter_pattern=logs.FilterPattern.all_events())
    policy(operator_role, ["dynamodb:GetItem", "dynamodb:PutItem"], [journal.table_arn])
    policy(operator_role, ["dynamodb:Query"], [telemetry_table.table_arn])
    policy(operator_role, ["dynamodb:UpdateItem"], [journal.table_arn], conditions={
        "ForAllValues:StringEquals": {"dynamodb:Attributes": ["workload_id", "record_key", "simulation_id",
            "status", "updated_at", "fault_restored", "error", "stop_reason"]},
        "StringEqualsIfExists": {"dynamodb:ReturnValues": ["NONE", "UPDATED_NEW"]}})
    policy(simulator_role, ["dynamodb:GetItem"], [journal.table_arn])
    policy(simulator_role, ["dynamodb:UpdateItem"], [journal.table_arn], conditions={
        "ForAllValues:StringEquals": {"dynamodb:Attributes": ["workload_id", "record_key", "simulation_id",
            "status", "updated_at", "deadline", "started_at", "attempted_requests", "completed_requests",
            "failed_requests", "elapsed_seconds", "elapsed_ms", "statuses", "fault_restored", "error", "stop_reason"]},
        "StringEqualsIfExists": {"dynamodb:ReturnValues": ["NONE", "UPDATED_NEW"]}})
    policy(simulator_role, ["dynamodb:GetItem"], [config_table.table_arn])
    policy(simulator_role, ["dynamodb:UpdateItem"], [config_table.table_arn], conditions={
        "ForAllValues:StringEquals": {"dynamodb:Attributes": ["workload_id", "version", "fault_delay_ms",
            "updated_at", "degraded_mode", "simulation_owner", "frostwatch_owner"]},
        "StringEqualsIfExists": {"dynamodb:ReturnValues": ["NONE"]}})
    policy(operator_role, ["dynamodb:Query"], [journal.table_arn + "/index/opened"])
    for role in (watcher_role, worker_role):
        policy(role, ["dynamodb:GetItem", "dynamodb:PutItem"], [journal.table_arn])
        policy(role, ["logs:FilterLogEvents"], [app_logs.log_group_arn, waf_logs.log_group_arn])
        policy(role, ["wafv2:GetWebACL", "wafv2:GetWebACLForResource"], [acl.attr_arn])
        policy(role, ["apigateway:GET"], [stage_arn])
        policy(role, ["dynamodb:GetItem"], [config_table.table_arn])
    policy(watcher_role, ["dynamodb:UpdateItem"], [journal.table_arn],
           conditions={"ForAllValues:StringLike": {"dynamodb:Attributes": [
               "workload_id", "record_key", "investigations", "expires_at",
           ]}})
    policy(watcher_role, ["dynamodb:PutItem"], [telemetry_table.table_arn])
    policy(watcher_role, ["lambda:InvokeFunction"], [app.function_arn])
    policy(watcher_role, ["bedrock:InvokeModel"], [
        f"arn:{Aws.PARTITION}:bedrock:{Aws.REGION}::foundation-model/amazon.nova-micro-v1:0",
    ])
    policy(worker_role, ["dynamodb:Query"], [journal.table_arn + "/index/opened"])
    policy(worker_role, ["dynamodb:ConditionCheckItem", "dynamodb:DeleteItem"], [journal.table_arn])
    policy(worker_role, ["dynamodb:UpdateItem"], [config_table.table_arn])
    policy(worker_role, ["wafv2:UpdateWebACL"], [acl.attr_arn])
    policy(worker_role, ["states:StartExecution"], [workflow_arn])
    # Callback APIs use a Step Functions task token as the resource selector.
    policy(worker_role, ["states:SendTaskSuccess"], ["*"],
           conditions={"StringEquals": {"aws:RequestedRegion": Aws.REGION}})

    state_role = iam.Role(stack, "ResponseWorkflowRole", path="/frostwatch/",
                          assumed_by=iam.ServicePrincipal("states.amazonaws.com", conditions={
                              "StringEquals": {"aws:SourceAccount": Aws.ACCOUNT_ID},
                              "ArnEquals": {"aws:SourceArn": workflow_arn},
                          }))
    policy(state_role, ["lambda:InvokeFunction"], [worker.function_arn])
    state = sfn.CfnStateMachine(stack, "ResponseWorkflow", role_arn=state_role.role_arn,
                                state_machine_name=execution_name, state_machine_type="STANDARD",
                                definition=workflow_definition(worker))

    scheduler_name = f"{PREFIX}-watch-schedule"
    scheduler_role = iam.Role(stack, "WatcherScheduleRole", path="/frostwatch/",
                              assumed_by=iam.ServicePrincipal("states.amazonaws.com", conditions={
                                  "StringEquals": {"aws:SourceAccount": Aws.ACCOUNT_ID}}))
    policy(scheduler_role, ["lambda:InvokeFunction"], [watcher.function_arn])
    scheduler_logs = stack.log_group("WatcherScheduleLogs", f"/aws/vendedlogs/states/{scheduler_name}")
    policy(scheduler_role, ["logs:CreateLogDelivery", "logs:GetLogDelivery", "logs:UpdateLogDelivery",
                            "logs:DeleteLogDelivery", "logs:ListLogDeliveries", "logs:PutResourcePolicy",
                            "logs:DescribeResourcePolicies", "logs:DescribeLogGroups"], ["*"])
    scheduler = sfn.CfnStateMachine(stack, "WatcherScheduleWorkflow", role_arn=scheduler_role.role_arn,
                                    state_machine_name=scheduler_name, state_machine_type="EXPRESS",
                                    definition=watcher_schedule_definition(watcher),
                                    logging_configuration=sfn.CfnStateMachine.LoggingConfigurationProperty(
                                        level="ERROR", include_execution_data=True, destinations=[
                                            sfn.CfnStateMachine.LogDestinationProperty(
                                                cloud_watch_logs_log_group=sfn.CfnStateMachine.CloudWatchLogsLogGroupProperty(
                                                    log_group_arn=scheduler_logs.log_group_arn))]))
    scheduler.node.add_dependency(scheduler_role.node.find_child("DefaultPolicy"))
    scheduled_workflow = sfn.StateMachine.from_state_machine_arn(stack, "WatcherScheduleTarget", scheduler.attr_arn)
    watch_rule = events.Rule(stack, "WatchSchedule", schedule=events.Schedule.rate(Duration.minutes(1)))
    watch_rule.add_target(event_targets.SfnStateMachine(scheduled_workflow, max_event_age=Duration.minutes(1), retry_attempts=0))
    for name, target in (("Cleanup", worker), ("Simulation", simulator)):
        rule = events.Rule(stack, name + "Schedule", schedule=events.Schedule.rate(Duration.minutes(1)))
        rule.add_target(event_targets.LambdaFunction(target, max_event_age=Duration.minutes(1), retry_attempts=0))
        lambda_.EventInvokeConfig(stack, name + "Invocation", function=target,
                                  max_event_age=Duration.minutes(1), retry_attempts=0)

    operator_api = api.RestApi(stack, "OperatorApi", rest_api_name=f"{PREFIX}-operator",
                               endpoint_types=[api.EndpointType.REGIONAL], cloud_watch_role=False,
                               deploy_options=api.StageOptions(stage_name="operator", throttling_rate_limit=10,
                                                               throttling_burst_limit=20))
    authorizer = api.CognitoUserPoolsAuthorizer(stack, "OperatorAuthorizer", cognito_user_pools=[pool])
    integration = api.LambdaIntegration(operator, allow_test_invoke=False)
    for route, verb in (
        ("health", "GET"), ("workloads/{workloadId}/metrics", "GET"), ("incidents", "GET"),
        ("incidents/{incidentId}", "GET"), ("incidents/{incidentId}/approve", "POST"),
        ("incidents/{incidentId}/reject", "POST"), ("workloads/{workloadId}/pause", "POST"),
        ("workloads/{workloadId}/simulations", "GET"), ("workloads/{workloadId}/simulations", "POST"),
        ("workloads/{workloadId}/simulations/{simulationId}", "GET"),
        ("workloads/{workloadId}/simulations/{simulationId}/stop", "POST"),
    ):
        resource = operator_api.root.resource_for_path(route)
        resource.add_method(verb, integration, authorizer=authorizer, authorization_type=api.AuthorizationType.COGNITO,
                            authorization_scopes=[cognito.OAuthScope.COGNITO_ADMIN.scope_name])
        if resource.node.try_find_child("OPTIONS") is None:
            resource.add_method("OPTIONS", integration)
    for status in ("DEFAULT_4XX", "DEFAULT_5XX", "UNAUTHORIZED", "ACCESS_DENIED", "THROTTLED"):
        headers = {"Access-Control-Allow-Origin": "'" + selected_origin + "'"}
        if status == "THROTTLED":
            headers.update({"Retry-After": "'3'", "Access-Control-Expose-Headers": "'Retry-After'"})
        operator_api.add_gateway_response(status, type=api.ResponseType.of(status),
                                          response_headers=headers,
                                          templates={"application/json": '{"error":"gateway_error","message":$context.error.messageString}'})

    outputs = {"OperatorApiUrl": operator_api.url, "OperatorUserPoolId": pool.user_pool_id,
               "OperatorClientId": login_client.user_pool_client_id, "OperatorIssuer": issuer,
               "OperatorLoginUrl": domain.base_url() + "/oauth2/authorize",
               "OperatorTokenUrl": domain.base_url() + "/oauth2/token",
               "OperatorOriginUrl": selected_origin, "OperatorRedirectUrl": selected_callback,
               "IncidentJournalName": journal.table_name, "ResponseWorkflowArn": state.attr_arn,
               "WatcherName": watcher.function_name, "ResponderName": worker.function_name,
               "WatcherScheduleWorkflowArn": scheduler.attr_arn, "TelemetryIngestName": ingest.function_name}
    for output, value in outputs.items():
        CfnOutput(stack, output, value=value, condition=enabled)
    for construct in stack.node.children:
        if construct not in existing and construct is not enabled and not isinstance(construct, CfnOutput):
            for resource in [construct, *construct.node.find_all()]:
                if hasattr(resource, "cfn_options"):
                    resource.cfn_options.condition = enabled
