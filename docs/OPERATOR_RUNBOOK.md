# Operator setup and controlled demonstration

For the new hosted multi-user operator workflow, see [browser dashboard deployment](BROWSER_DEPLOYMENT.md) and the [simulator API contract](SIMULATOR_API.md). The existing loopback workflow below remains available for the frozen deployment while CloudFormation reconciliation is blocked.

## Connect the dashboard

Use the existing AWS profile `winterhack` in Sydney. The local dashboard and operator API are served together on loopback and use the profile's authenticated AWS session. No Cognito user needs to be created or signed in for the demo. From the repository root, build and start the dashboard:

```powershell
npm --prefix dashboard ci
npm --prefix dashboard run build
python -m scripts.operator_local
```

Open [the local dashboard](http://localhost:5174/) and select **Connect Live**. Review the health, live apply and pause indicators. The operator buttons submit only the exact proposal digest through the local service. The AWS identity is recorded in the existing decision journal. The service binds to `127.0.0.1` and accepts mutation requests only from its own local browser origin. The public operator API continues to require Cognito access tokens until that infrastructure is separately retired.

The Amplify storefront remains independent. For a lifecycle replay, disconnect and choose **Mock Lifecycle Replay**. Use **Saved Sandbox Eval** to inspect predicted effects.

## Frozen deployment and verified result

The reviewed operator package is installed directly on the existing Sydney Lambda functions. CloudFormation returned `UPDATE_ROLLBACK_COMPLETE` on three attempts because its delegated security token was invalid. The stack's template and artifact parameters are older than the actual package and the Watcher fixed strategy. All three actual live-apply gates and the stack parameter are disabled. Keep the deployment frozen until the delegated-token issue is resolved and a reconciliation change set is reviewed.

The [live demonstration report](LIVE_DEMONSTRATION.md) records the verified 75.5% application p95 reduction, human approval, recovery and automatic rollback. The storefront was restored to delay zero, degraded mode off, version 9, with no active mitigation. The public API retains its existing authorization and apply-disabled state; it is unnecessary for the local demo.

## Read-only live segment

Keep `EnableLiveApply=false`. Open the storefront and local operator dashboard. Verify the dashboard loads health, the latest six completed telemetry minutes, and recent incidents. The API reports an empty list if the watcher has not detected an incident. Run at most one normal read smoke and one genuine surge read smoke against the registered demo:

```powershell
python -m simulator.run normal --live --requests 12 --rps 2
python -m simulator.run flash --live --requests 20 --rps 4
python -m scripts.telemetry --minutes 6 --lag-seconds 120
```

Expect successful health and catalog reads. Allow up to two minutes for telemetry delivery. A genuine surge needs a warmed baseline and supporting evidence to be classified. Sparse activity can yield no incident. Demonstrate the contrasting harmful traffic, approval rejection, measured success, rollback and drift using the dashboard’s saved captures and the local evaluation. The WAF and config actions in those captures are isolated.

```powershell
python -m scripts.investigate evaluate
python -m scripts.investigate evaluate-refinement --probe-local-cache
```

## Controlled live cache procedure (reference only)

### Prerequisites and deployment

Obtain explicit authorization for the reviewed operator deployment with live apply off, temporary enablement and subsequent disablement, and one 350 ms fault with restoration. These decisions cannot approve the eventual mitigation. Connect the local operator with the existing AWS session before enabling live apply. The human operator must be available to approve or reject the exact proposal and pause if needed.

1. Confirm Sydney in AWS Settings under View all projects > Overview > Additional Info > Region and check spend under Billing. Verify stack ownership, schedules and worker health. Save the current template, parameter values and artifact keys. Record `python -m scripts.stack get-config` privately. Require zero delay, degraded mode off, no owner, no active or pending mitigation, no unresolved review, no other changes and an unpaused workload. Check remaining scheduled allowance for two fixed calls, including legacy reservations. Empty minutes after warm-up can trigger separate request-drop investigations within the same daily cap.
2. Use the reviewed CDK template for every update. Prepare the operator-only update with `python -m scripts.stack deploy --template <reviewed-template> --operator-zip <reviewed-zip> --analyst-strategy fixed --live-apply false`. Reuse an existing reviewed plan if available. Require in-place updates, unchanged storefront, data, permissions, schedules and model access. Execute only authorized plans using `python -m scripts.stack execute-plan --change-set <reviewed-arn>`. Check stack completion, function hashes, Watcher strategy, schedules and local operator health with apply off. On deployment failure check CloudFormation rollback. For a code regression review a return to the saved previous template and package with apply off.
3. After explicit clearance prepare `python -m scripts.stack deploy --template <reviewed-template> --live-apply true`. Require only the flag change, then execute that reviewed plan. Verify local operator `GET /health` reports `live_apply_enabled=true` and `paused=false`. Prepare and review the matching `--live-apply false` plan immediately. Disable on every exit. Do not leave apply on while waiting for access.

### One timed attempt

Count one readiness GET, 60 baseline requests, 12 delayed requests, 12 verification requests, three responder canaries and two final checks (90 total). Cap controlled HTTP traffic at 100 requests and four per second across senders. Avoid background storefront browsing. Private Lambda cache checks are separate. Do not use the self-restoring slow simulator profile for this lifecycle.

1. Near the start of each of five consecutive UTC minutes run `python -m simulator.run normal --live --requests 12 --rps 2 --seed 7` once. Expect ten catalog and two health reads per burst. Stop on errors or gaps. Require at least ten application requests and five catalog latency samples per minute, healthy latency and a refreshed snapshot. Verify the private probe serves a fresh cached read for this workload with enough lifetime for the 300-second action plus approval time. The scheduled capture lags. Confirm the exact five baseline minutes in the incident before approval.
2. At the next minute boundary recheck the version and ownership and run `python -m scripts.stack set-config --version <baseline-version> --fault-delay-ms 350 --degraded-mode false` once. Allow config propagation, then run one identical normal burst within that minute. Record the fault version and UTC window. Stop sending traffic until verification. Look for that specific window after log delivery.
3. Require the dependency signal, a validated Bedrock slow dependency with confidence at least 0.65, supported catalog `enable_cached_reads`, fresh owned probe, complete pre-apply measurements, unchanged fault version and Cedar permission. Inspect the target, 300-second TTL, sandbox and matching policy and approval digests. The authenticated human selects **Approve Exact Action** while pending within three minutes. Leave time for the scheduled callback and the apply slot at seconds 25 through 45. Missing evidence, fallback, expiry or conflict ends the attempt.
4. Wait for `VERIFYING`. Round the actual apply time plus 60 seconds up to the next whole UTC minute. In that minute run `python -m simulator.run normal --live --requests 12 --rps 1 --seed 7` once. The lower rate leaves room for the three automatic canaries. Keep the injected delay in place. Allow 60 seconds after the minute closes for log delivery.
5. Save actual `verification.before_after` values, UTC bounds and source. Require complete, target-bound catalog windows with at least five scoped requests each. Success requires at least five successful fresh cached GETs, catalog **application** p95 down at least 100 ms and at least 20%, all three canaries successful and app 5xx fraction no more than three percentage points above its prior value. Record `RESOLVED` and `verification.status=recovered`. Probe time and sandbox estimates cannot establish recovery.

### Restoration and failure paths

- On regression, unexpected status or uncertainty, stop traffic and pause new applies. Reject a pending proposal or confirm expiry. If no action was applied, verify no outstanding approval, active record or owner before clearing the delay. Do not retry the fault. The verification deadline is four minutes. Successful actions also roll back at the five-minute TTL. Pause permits rollback.
- After apply, wait for the second reconciliation at least 60 seconds after restore. Require `ROLLED_BACK`, `rollback.status=restored`, `verification.rollback_verified=true`, released ownership, no active record and degraded mode off. Rollback preserves the delay. On drift, unclear ownership or `NEEDS_REVIEW`, leave applies paused, preserve the journal, disable apply and escalate to the owner. Never overwrite a drifted or owned configuration.
- Read the latest version and confirm only expected changes. Clear the injected delay using `python -m scripts.stack set-config --version <current-version> --fault-delay-ms 0 --degraded-mode false`. Verify zero delay, degraded mode off and no owner. Versions must increase. Execute the reviewed disablement plan. Verify the stack and local operator health both show apply off. Check one health and one normal catalog GET for HTTP 200 and uncached behavior. Compare the final settings with the original, allowing for version and timestamp changes.

## Resource usage and teardown

The existing public operator API is capped at two requests/second with a burst of five. Local dashboard polling uses the existing AWS session directly. Two idle minute schedules total about 86,400 Lambda invocations in 30 days. At 512 MB and about 1.05 seconds per watcher invocation and 0.76 seconds per cleanup invocation in the audit sample, that is roughly 39,000 GB-seconds, or about USD 1 in compute before credits or Free Tier. DynamoDB, API Gateway, logs, artifacts, Amplify, Cognito, Bedrock and workflow executions depend on usage. A single open dashboard polling three endpoints every 30 seconds issues about 8,640 local API GETs per day, plus preflights and incident details.

The scheduled budget is 12 attempted Nova Micro calls per UTC day. Fixed investigations use at most two calls each and adaptive investigations use at most four each. Normal or unwarmed observations and dashboard reads trigger zero model calls. Logs expire after one day. Samples and aggregates expire after 30 minutes and two hours. Ordinary closed incidents and pause audit records expire after seven days. Active and review-required journals retain their snapshots. The regional WAF base price is USD 5/month plus requests through January 2027. From February 1, 2027, one protected API stage costs USD 0.01/hour (about USD 7.30/month) plus requests. [AWS WAF pricing](https://aws.amazon.com/waf/pricing/) · [AWS Lambda pricing](https://aws.amazon.com/lambda/pricing/) · [Bedrock pricing](https://aws.amazon.com/bedrock/pricing/)

For a full teardown, first pause and verify there is no pending owned restoration. Run `python -m scripts.stack destroy --confirm FrostwatchPhase1` only after authorizing deletion of the storefront and its data. It empties the owned artifact prefixes and deletes the owned stack. Check project spend in AWS Settings → Billing.
