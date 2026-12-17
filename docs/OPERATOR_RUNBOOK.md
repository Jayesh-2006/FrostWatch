# Operator setup and controlled demonstration

## Connect the dashboard

The deployed operator API allows `http://localhost:5174`. The operator dashboard runs locally. The Amplify site hosts the storefront.

1. In the Sydney Cognito user pool identified by `OperatorUserPoolId`, have the project owner invite the intended operator. Assign `readers` for the read-only demo or `operators` for decisions and pause. Share temporary credentials privately. Public self-registration is disabled.
2. From the repository root, with the Python 3.12 environment and Node.js 22 installed per the [README](../README.md), start the dashboard in PowerShell.

   ```powershell
   $stack = .\.venv\Scripts\python.exe -m scripts.stack outputs | ConvertFrom-Json
   $env:VITE_OPERATOR_API_BASE_URL = $stack.OperatorApiUrl
   $env:VITE_WORKLOAD_ID = $stack.WorkloadId
   $env:VITE_COGNITO_LOGIN_URL = $stack.OperatorLoginUrl
   $env:VITE_COGNITO_TOKEN_URL = $stack.OperatorTokenUrl
   $env:VITE_COGNITO_CLIENT_ID = $stack.OperatorClientId
   $env:VITE_COGNITO_REDIRECT_URI = $stack.OperatorRedirectUrl
   Set-Location dashboard
   npm ci
   npm run dev
   ```

3. Open [the local dashboard](http://localhost:5174/), choose **Sign In / Live API**, and select **Sign In via Cognito Hosted UI**. The dashboard performs authorization code with S256 PKCE and keeps the 15-minute access token in memory. Confirm the role and the live apply indicator after sign-in. For the API shapes and error codes, see the [incident contract](INCIDENT_CONTRACT.md).
4. Open the URL from `$stack.StorefrontUrl` to browse the hosted catalog. Return to the repository root before running the remaining commands. An empty live incident list is expected at low traffic. For the incident lifecycle walkthrough, sign out and select **Mock Lifecycle Replay**. Use **Saved Sandbox Eval** to show the scope, collateral estimate and evidence behind candidates.

For a different dashboard origin, set both `--operator-origin` and `--operator-callback` on the CDK deployment. The localhost settings cover `http://localhost:5174/`. The storefront is independent and the operator API has its own gateway throttles. The Lambda-based read-only connectivity check is run through `python -m scripts.operator_smoke`. It creates a temporary Cognito reader, performs bounded HTTP requests and deletes the reader in a cleanup block.

## Read-only live segment

Keep `EnableLiveApply=false`. Open the storefront and operator dashboard. Verify the dashboard loads health, the latest six completed telemetry minutes, and recent incidents. The API reports an empty list if the watcher has not detected an incident. Run at most one normal read smoke and one genuine surge read smoke against the registered demo:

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

## Authorized live cache demonstration

Run this segment only after explicit approval to enable live apply and to inject a temporary catalog delay on the owned demo. Keep a second operator available to pause and inspect restoration. Record the baseline config from `python -m scripts.stack get-config`. Start only when delay is zero, degraded mode is off, and there is no `frostwatch_owner`, no active mitigation, and no unresolved `NEEDS_REVIEW`.

1. Prepare and review the existing stack update with `python -m scripts.stack deploy --live-apply true`, then execute its reviewed change set with `python -m scripts.stack execute-plan --change-set <reviewed-change-set-arn>`. Confirm `GET /health` reports `live_apply_enabled: true` and `paused: false`. Any actual change still requires an exact-digest decision by an authenticated operator.
2. Warm five complete UTC minutes with `python -m simulator.run normal --live --requests 12 --rps 2` once per minute. Align each burst near the start of its own minute. Keep a written count. Cap the entire segment at 100 controlled workload requests including the responder’s three canary reads, and cap any burst at four requests/second. Stop the rehearsal if the storefront returns errors or if another operator is changing the workload.
3. At the start of the next minute, use `python -m scripts.stack set-config --version <baseline-version> --fault-delay-ms 350 --degraded-mode false`. Send a single 12-request normal read burst at two requests/second in that minute. Read the resulting incident if one opens. A usable cache action requires the private workload-bound cache probe, enough scoped evidence, a matching configuration version and a current Cedar decision.
4. Review the sandbox, target and digest. Approve that exact action within its three-minute window only if it is pending and supported. The worker waits for an apply slot within the UTC minute to leave time for post-propagation evidence. No eligible proposal, any conflict, a rules fallback, or an expired decision means stop the live attempt and use the saved replay. Leave safety gates in place.
5. Wait for `VERIFYING`. In the first full UTC minute that starts at least 60 seconds after apply, send one normal 12-request read burst. The responder performs three bounded catalog canaries. A successful result shows `RESOLVED`, fresh cached reads, healthy canaries, and lower scoped p95. Sparse, late or regressed evidence triggers rollback. The maximum verification period is four minutes and the action TTL is five minutes. `RESOLVED` can later become `ROLLED_BACK` after TTL cleanup.
6. On regression, unexpected configuration, or unclear status, pause from the dashboard and stop traffic. Wait for `ROLLED_BACK` and confirm `rollback.status: restored`. Pause remains compatible with rollback. If the incident reports `NEEDS_REVIEW`, preserve the journal, leave applies paused, and ask the project owner to reconcile the drift against the stored snapshot. Avoid further config edits while the responder owns the flag.
7. Once the responder has released its ownership, read the current version with `python -m scripts.stack get-config`. Restore the injected delay with `python -m scripts.stack set-config --version <current-version> --fault-delay-ms 0 --degraded-mode false`. Verify the latest version, zero delay and degraded mode off. Confirm storefront health. Prepare, review, and execute a stack change set with `--live-apply false` and recheck `GET /health`.

## Resource usage and teardown

The operator API is capped at two requests/second with a burst of five. Two idle minute schedules total about 86,400 Lambda invocations in 30 days. At 512 MB and about 1.05 seconds per watcher invocation and 0.76 seconds per cleanup invocation in the audit sample, that is roughly 39,000 GB-seconds, or about USD 1 in compute before credits or Free Tier. DynamoDB, API Gateway, logs, artifacts, Amplify, Cognito, Bedrock and workflow executions depend on usage. A single open dashboard polling three endpoints every 30 seconds issues about 8,640 API GETs per day, plus preflights and incident details.

The model budget is six anomalous investigations or 12 Nova Micro calls per UTC day. Normal or unwarmed observations and dashboard reads trigger zero model calls. Logs expire after one day. Samples and aggregates expire after 30 minutes and two hours. Ordinary closed incidents and pause audit records expire after seven days. Active and review-required journals retain their snapshots. The regional WAF base price is USD 5/month plus requests through January 2027. From February 1, 2027, one protected API stage costs USD 0.01/hour (about USD 7.30/month) plus requests. [AWS WAF pricing](https://aws.amazon.com/waf/pricing/) · [AWS Lambda pricing](https://aws.amazon.com/lambda/pricing/) · [Bedrock pricing](https://aws.amazon.com/bedrock/pricing/)

For a full teardown, first pause and verify there is no pending owned restoration. Run `python -m scripts.stack destroy --confirm FrostwatchPhase1` only after authorizing deletion of the storefront and its data. It empties the owned artifact prefixes and deletes the owned stack. Check project spend in AWS Settings → Billing.
