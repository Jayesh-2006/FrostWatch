# Hosted dashboard deployment

The existing Sydney `FrostwatchPhase1` stack remains the deployment boundary. The dashboard is a separate static Amplify Hosting app in that stack (`dp6cq0pkeuztf`), with an `operator` branch. It uses the existing Cognito pool, public OAuth client, operator API and journal. The storefront hosting app (`d3j5miak3mnth6`) remains independent. See [simulator contract](SIMULATOR_API.md).

## Deployed state — 19 December 2026

`FrostwatchPhase1` reached **`UPDATE_COMPLETE`** at `2026-12-19T10:28:48Z` (`15:58:48 IST`), and the `operator` Amplify branch published successfully. **No separate simulator Amplify app is deployed.**

- **Operator Dashboard URL:** `https://operator.dp6cq0pkeuztf.amplifyapp.com/`
- **Dedicated Traffic Simulator URL:** `https://operator.dp6cq0pkeuztf.amplifyapp.com/simulator`
- **Storefront URL:** `https://demo.d3j5miak3mnth6.amplifyapp.com`
- **Operator API URL:** `https://7ys8ea14gc.execute-api.ap-southeast-2.amazonaws.com/operator/`
- **Cognito User Pool / Client:** `ap-southeast-2_JQiBdu6gE` / `1bb5qsi8e07jjktr1ln8bboebg` (callback & logout: `https://operator.dp6cq0pkeuztf.amplifyapp.com/`)
- **Safety gates:** `EnableLiveApply=false`, `EnableSimulationFault=false`, `EnableScheduledBedrock=true`, `AnalystStrategy=fixed`. Storefront config remains at `version=9`, `fault_delay_ms=0`, `degraded_mode=false`, WAF has `0` rules.

Because the Cognito app client registers only the root callback `/` and Amplify `customRules` is empty:
- The Vite build writes an identical fallback copy at `dist/simulator/index.html` so direct navigation to `/simulator` and `/simulator/` returns HTTP 200 without modifying Amplify app settings.
- Signing in from `/simulator` redirects through the registered root callback `/` and stores the internal return path (`"/"` or `"/simulator"`) transiently alongside the PKCE state in `sessionStorage`, returning the user directly to `/simulator` after code exchange.
- Switching between `/` and `/simulator` in the top navigation bar uses client-side routing (`history.pushState`) so in-memory Cognito tokens stay intact. Opening a new browser tab or refreshing the page clears in-memory tokens and requires signing in again.

At the initial deployment, live `slow` fault injection and live mitigation apply were disabled, and `flood`, `scrape`, and `mixed` were offline-only. The simulator API keeps only the latest run per workload. See [STATUS.md](STATUS.md) for the subsequent live scenario support deployment, authenticated traffic verification and remaining limitations.

## Earlier rollback (historical — 19 December 2026, 10:00:49 UTC)

The earlier attempt rolled back at 10:00:49 UTC before the later successful update at 10:28:48 UTC. The notes below are preserved as historical troubleshooting context. See [verification results](STATUS.md#earlier-deployment-attempt-and-verified-rollback-historical).

### Credential investigation

- Sydney CloudTrail recorded a successful `ExecuteChangeSet` management call at 09:58:06 UTC. Four seconds later, CloudFormation recorded an invalid security token on creation of the Amplify app, REST resource, simulator role and simulator log group. The regional CloudTrail sample around the failure contained no matching downstream create events. It cannot identify the exact credential rejected by AWS.
- The stack has no execution role. CloudFormation normally derives a temporary session from the caller in this configuration. The same failure appeared with the SDK and AWS Toolkit across several temporary credentials. After rotation, the local login profile passed STS and direct Lambda reads. At 10:08:26 UTC an individual operator drift diagnostic still returned `UNKNOWN` with empty actual properties. The full drift scan had reported `DETECTION_FAILED` with internal failures. These results point to the delegated credential path. The exact AWS-side cause remains unconfirmed. A drift probe also cannot compare deployed Lambda code, so verification used direct hashes. [CloudFormation roles](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-iam-servicerole.html) · [Drift limitations](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-stack-drift.html)
- The project reported `FREE`. The caller's managed role has AdministratorAccess with no permissions boundary. Project service controls still apply. AWS lists the proposed regional services in its Free plan and protects managed roles under `/managed/`. The proposed service role would be under `/frostwatch/`. The error provides no evidence of an explicit plan denial. Direct write eligibility remains untested. Confirm Sydney in AWS Settings → View all projects → Overview → Additional Info → Region and check usage and credits in AWS Settings → Billing. [Supported services](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html) · [Managed project policies](https://docs.aws.amazon.com/accounts/latest/reference/scps-and-rcps-for-projects.html)
- **First recovery option** — A fresh console sign-in followed by reauthentication of the `winterhack` profile could replace the underlying session. The successful and failed deployment events sampled across 17–19 December shared the same underlying session creation timestamp despite temporary credential rotation. A new sign-in remains untested and requires the project owner. Verify the project identity, then use a single diagnostic on an existing resource and require meaningful actual properties. If successful, compare against the frozen state and prepare a new change set for review. The old change set is spent. [AWS login sessions](https://docs.aws.amazon.com/cli/latest/reference/login/) · [Change-set execution](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-changesets-execute.html)
- **Stack-managed recovery option** — With separate approval, use a least-privilege CloudFormation execution role trusted by `cloudformation.amazonaws.com`, with operator deployment, rollback, artifact-read and scoped role-passing permissions. The caller needs permission to create/configure that role and `iam:PassRole` to CloudFormation. No matching role was found under the project path. This changes the credential source and could resolve delegation failures. The role association persists for future stack operations and cannot be detached. Reassess who can update the stack before approving it. If this is unsuitable, provide AWS Support the stack event times, drift detection ID and CloudTrail request IDs privately. [Service-role implications](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-iam-servicerole.html)

### Direct Sydney deployment proposal — approval required

Use the already staged, hash-checked ZIP and existing operator API. Preserve the frozen storefront, WAF, telemetry and incident tables, Watcher, Responder, Step Functions and their schedules. Limit the simulator to bounded normal/flash reads and offline fixtures. Keep both environment flags explicitly false. Omit config-table writes from the simulator role so it cannot inject a fault. The existing browser publisher expects CloudFormation outputs that this route would lack. Use the actual newly created app ID and branch URL for a manual static upload and build settings, recorded privately.

| Scope | Proposed changes and required permissions |
|---|---|
| Baseline | Read stack outputs and actual state, including Lambda configuration, revisions and policy, API resources, gateway responses, deployment ID, Cognito client settings and IAM policies. Verify frozen and candidate artifacts using scoped S3 object reads. Record only nonsecret settings. |
| Simulator | Create one 256 MB Lambda, one execution role under `/frostwatch/`, a one-day log group and one minute EventBridge rule with a single invoke target. Require scoped IAM role creation, tagging, inline policy management and pass-role to Lambda, Lambda create/configure and invoke-permission management, log group creation and retention, and EventBridge rule/target management. Restrict invocation to the rule ARN. Runtime needs log stream writes, journal GetItem and attribute-limited UpdateItem for simulation state. No WAF, Bedrock or configuration mutations. |
| Operator | Update only the operator Lambda code and environment using revision checks. Preserve all other settings, require both flags false, and grant the existing operator role only the extra journal UpdateItem fields needed for cancellation. Require `lambda:UpdateFunctionCode`, `lambda:UpdateFunctionConfiguration`, scoped invocation permissions and role-policy updates. |
| API Gateway | Add three resource paths, four authenticated methods, three OPTIONS methods and their integrations to the operator API. Reuse its Cognito authorizer and access scope. Set exact HTTPS CORS on Lambda and gateway errors. Create a new deployment for the existing operator stage, retaining its previous deployment ID. Keep prior throttles initially. Require scoped API Gateway GET, POST, PUT, PATCH and DELETE for setup and reversal. Check for pending unrelated API edits before deployment. |
| Cognito and Amplify | Create one separate static WEB app and `operator` branch, upload a prebuilt ZIP, and verify the deployment job. Require Amplify app/branch create, read, tagging, deployment and removal permissions. Use the actual HTTPS origin plus trailing slash for callback and logout. Read and preserve all writable properties of the existing public client before `cognito-idp:UpdateUserPoolClient`. Retain existing valid callbacks. Keep self-sign-up closed. Individual user creation, group assignment and cleanup are separate Cognito admin operations. |

For rollback, include the inverse permissions for resources created by this deployment, including EventBridge disable/remove targets/delete rule, Lambda remove permission/delete function, IAM delete inline policy/delete role, log group deletion and Amplify branch/app deletion. All proposed permissions are scoped to owned resources. The list is an assessment, with no permission changes applied. [API management](https://docs.aws.amazon.com/apigateway/latest/developerguide/permissions.html) · [Cognito client updates](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pool-updating.html) · [Manual hosting](https://docs.aws.amazon.com/amplify/hosting/userguide/manual-deploys.html)

**Incremental cost example.** For a 30-day month, two users polling four endpoints every 30 seconds for an hour daily generate 28,800 reads. Budget 60,000 REST calls including preflights and controls, plus 43,200 scheduled simulator invocations. Assuming 100 ms average billed duration at 256 MB for those 103,200 Lambda calls, the API and Lambda subtotal is about USD 0.27. Add 200,000 DynamoDB read units, 5,000 writes, 0.1 GB standard logs, 0.01 GB static storage and 1 GB served. The modeled total is about **USD 0.52 per month** before eligible allowances. One additional 60-second worker run at 256 MB costs about USD 0.00025 in Lambda duration. Actual traffic, response transfer, log storage, model investigations, storefront requests and existing infrastructure costs are separate. The current Cognito Essentials pool has a 10,000 direct-login MAU allowance subject to shared usage. [AWS regional price files](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-the-aws-price-list-bulk-api-fetching-price-list-files-manually.html) · [Amplify Hosting](https://aws.amazon.com/amplify/amplifyhosting/) · [Cognito](https://aws.amazon.com/cognito/pricing/)

**Rollback order.** Repoint the operator stage to its saved deployment to stop new starts. Stop or drain any run and verify zero delay and no owner before disabling the simulator schedule. Restore the operator package from the verified frozen ZIP, environment, IAM policy, permissions, Cognito client and gateway responses. Remove only the newly added API methods, integrations, resources, deployment, rule, worker, role, log group and dashboard hosting. Preserve the journal and all existing data. Recheck original IDs, hashes, health, auth, telemetry and scheduled worker metrics.

**Drift implications.** Direct edits would add unmanaged operator Lambda, IAM, stage, CORS and Cognito changes to existing package/strategy drift. New resources would sit outside stack teardown. Record every created ID and prior setting. Before another stack update, reconcile modified properties, then import eligible new resources or remove and recreate them in a controlled cutover. Duplicate API paths and fixed Lambda names can block creation. Review a fresh change set against live state before execution. [Resource import](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/import-resources-automatically.html)

## Reconcile the frozen backend first

The live slow-dependency demonstration used a directly updated package after CloudFormation delegated-token failures. On 19 December, the project was accessible with profile `winterhack` and reported Free plan. The stack reported `UPDATE_ROLLBACK_COMPLETE` and previously unexamined drift. Its retained artifact key differs from the common deployed Lambda code hash, which exactly matches `.local/operator-slow-review.zip`. The actual Watcher strategy is fixed. Operator, Watcher and Responder live-apply flags are all false. CloudFormation events confirm the security token errors on those three functions. A fresh drift detection returned `DETECTION_FAILED` with internal failures across the existing stack; its result is unknown. Preserve the frozen package and the current configuration until CloudFormation reconciliation can be completed.

Confirm the selected Region in AWS Settings > View all projects > Overview > Additional Info > Region and current spend in AWS Settings > Billing. Use only the existing Sydney project. No plan upgrade is required by this implementation.

```powershell
python -m infrastructure.app
python -m scripts.package_operator --output .local/browser-operator.zip
python -m scripts.stack deploy --operator-zip .local/browser-operator.zip --analyst-strategy fixed --live-apply false --simulation-fault false --host-operator true
```

Review the resulting change set. Keep the existing user pool, app client, journal, workloads, WAF, storefront and data. The expected additions are the dashboard app/branch, authenticated simulation methods, simulator Lambda and minute schedule, and narrowly scoped role permissions. The updated package also reconciles the frozen operator Lambda code and fixed strategy. The hosted branch's generated HTTPS URL supplies the exact allowed API origin, OAuth callback and logout URL. Execute only after checking this diff and the delegated-token issue. If CloudFormation again rejects the delegated token, retain the frozen stack and record the actual failure. Do not switch to unmanaged direct updates.

The 19 December preview is historical. Its local template and ZIP are under `.local/browser-cdk/` and `.local/browser-operator.zip`. The private preview in `.local/browser-change-set.json` recorded 27 additions, 45 modifications and removal of the superseded operator API deployment. Sixteen Lambda permissions had conditional replacements. No protected resource removal or replacement was proposed. The update failed and rolled back. Use only a newly reviewed change set after resolving the credential issue.

```powershell
python -m scripts.stack execute-plan --change-set <reviewed-change-set-arn>
python -m scripts.stack outputs
```

## Dashboard handoff to Antigravity

Use the following public build settings from the stack outputs. Frontend code and simulator GUI belong to Antigravity.

| Vite variable | Stack output |
|---|---|
| `VITE_OPERATOR_API_BASE_URL` | `OperatorApiUrl` |
| `VITE_WORKLOAD_ID` | `WorkloadId` |
| `VITE_COGNITO_LOGIN_URL` | `OperatorLoginUrl` |
| `VITE_COGNITO_TOKEN_URL` | `OperatorTokenUrl` |
| `VITE_COGNITO_CLIENT_ID` | `OperatorClientId` |
| `VITE_COGNITO_REDIRECT_URI` | `OperatorRedirectUrl` |

Restore the existing Cognito authorization-code PKCE helper. Redirect on sign-in, validate state, exchange code, hold access and refresh tokens in memory, support expiry/refresh/sign-out, and send the access token for every live API call. Never embed an AWS key, temporary password or token in Vite environment variables. Public deployment settings can be written to a local `.env.local` file. Display simulated progress and offline provenance as specified in the API contract. Read-only access must work without mutation controls. The API enforces the Cognito group on every request.

After the frontend is ready, build the static assets and publish them to the stack-owned Amplify branch. This manual deployment supports uncommitted integration work and requires no repository push.

```powershell
npm --prefix dashboard ci
npm --prefix dashboard run build
python -m scripts.publish_storefront --dashboard --dist dashboard/dist
```

The publish command validates the built API and Cognito settings and uploads the Vite build with `index.html` at the archive root. Open `OperatorDashboardUrl`. See [manual Amplify Hosting deployments](https://docs.aws.amazon.com/amplify/hosting/userguide/manual-deploys.html).

## Account provisioning

Use the existing Cognito user pool in the Sydney console. Create a separate user per teammate with a unique username and temporary password, then assign `readers` for monitoring only or `operators` for simulation controls and exact proposal decisions. Self-registration is disabled. Deliver temporary passwords privately only after the teammate list is confirmed. Users change their password at their first Hosted UI sign-in. No AWS team-member credentials are needed in the browser. Do not share one Cognito login among teammates.

## Integration acceptance

1. Confirm all three apply gates and the simulator fault gate are false, the stack is aligned, and the existing workload reports healthy.
2. Use two independently authenticated browser sessions. Verify both can load the shared telemetry, incidents and simulation status. Confirm a logged-out request receives 401, a user outside either group receives 403, and a reader cannot start/stop a simulation or approve a proposal. Check CORS from the hosted branch and a foreign origin. Confirm ID tokens are rejected.
3. Have an operator start one offline flood fixture with 12 requests. A second operator sees the same queued/running run, receives a conflict if starting another, and can stop the active run. Check completion or stopping and the shared status. Fixture generation does not send traffic to AWS or feed the detector.
4. With fault gate and live apply off, exercise one bounded normal read simulation, observe its HTTP counts, and allow telemetry delivery. Confirm the second session sees the same workload metrics. Check rejection of invalid scenario/mode, counts, rates and unknown workloads. With owner clearance, live flood, scrape and mixed can be exercised within the same caps.
5. Slow live injection is gated until explicitly authorized. After authorization, review the gate-only change with `EnableLiveApply=false`, verify zero baseline delay and no config owner, then start one bounded slow run. Verify ownership and delay restoration, including cancellation and scheduled cleanup after worker interruption. Disable the fault gate on exit. Any unresolved ownership leaves the run in `NEEDS_REVIEW` and blocks new runs. The browser slow profile is a short fault smoke, and the full timed mitigation demonstration follows the separately approved [operator runbook](OPERATOR_RUNBOOK.md). The earlier measured lifecycle is documented in [LIVE_DEMONSTRATION.md](LIVE_DEMONSTRATION.md).

The simulator adds one small scheduled Lambda, no new database, and one shared journal record. Starts are queued until the next minute schedule. A running worker checks the stop state and pause flag while sending. It cannot select an arbitrary destination. The scheduled worker handles a stale claim after its deadline and restores only its owned simulated delay. Offline fixtures do not write telemetry. The existing stack teardown includes the dashboard and simulator resources; keep the stack while teammates are using it, and use the existing teardown procedure only after explicit authorization and verifying no owned changes remain.
