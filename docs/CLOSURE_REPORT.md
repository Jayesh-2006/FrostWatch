# Frostwatch Phase 1 closure report

Internal review · 17 December 2026 · Frost Watch, Sydney (`ap-southeast-2`)

The storefront and operator backend are operational. **Live apply is disabled.** The dashboard runs locally against the deployed operator API. The AWS journal had no recent incidents or active mitigation during the audit. The full approval-to-recovery lifecycle was exercised in isolation.

## Implemented and verified

| Area | Deployment and evidence |
| --- | --- |
| Frosty Finds | Hosted storefront and workload health both returned HTTP 200. The deployed catalog returned eight synthetic products. The associated regional WAF had zero rules and a default allow action. App config was at version 5, with zero injected delay, degraded mode off and no Frostwatch owner. |
| Operator API | With a temporary Cognito reader, health, the six-minute telemetry capture and incident listing returned 200. Unknown incident detail returned 404. Missing and ID tokens returned 401. A valid token without a group and a reader's pause request returned 403. The registered localhost origin passed read and write-route CORS preflights with 204. The storefront development origin got 403 on preflight. The temporary reader was deleted. |
| Dashboard | Headless Chrome completed hosted Cognito sign-in with one live PKCE exchange, read health, metrics and incidents through the deployed API, cleared callback state and returned to fixtures on sign-out. The client sends the selected proposal digest on decisions and a Boolean on pause. The audit fixed a lost callback under React Strict Mode, stale responses after disconnect, overlapping polls, unstable incident selection when the list changes, and Vite's fallback to an unregistered port. These dashboard changes are local. |
| Telemetry and detection | The deployed Watcher persisted a six-minute capture ending at 15:03 UTC, with two app requests joined to two WAF observations. Both minute schedules were enabled. In the sampled half hour, CloudWatch reported 29 Watcher and 30 Responder invocations with zero errors or throttles. The six offline scenarios and both five-scenario refinement suites exercised normal, genuine demand, flood, scraping, slow dependency and mixed traffic. Sydney Nova Micro was available and authorized. The audit made no direct model calls. |
| Incident journal and orchestration | The DynamoDB journal and Standard Step Functions workflow are deployed. No executions were listed. The local DynamoDB emulator and existing mock worker checks verified durable decision state across journal recreation, exact digest, rejection, repeat apply, pause, recovery, expiry, rollback and drift escalation. |
| Mitigation safety | Supported actions are scoped WAF rate limits and cached catalog reads. Cedar, fresh evidence, expiry, pause, target version and immutable approval gate apply. The worker takes a rollback snapshot, verifies scoped recovery and restores owned changes on failure or TTL. Local checks covered denied writes, interrupted and ambiguous apply, insufficient evidence, shopper regression and `NEEDS_REVIEW` on drift. |

## Limits for review

- The audit kept live apply off and made no live approve, reject, pause, fault-config, WAF enforcement or rollback changes. Successful live incident detail, positive operator writes, Step Functions callback delivery and real WAF or cache recovery are unverified. The replay is the demonstration path for those outcomes.
- Cognito has a single localhost callback and the operator API a single allowed origin. The hosted sign-in cookie can survive dashboard sign-out. MFA is off on the deployed pool.
- Sparse traffic can produce a fresh capture with zero requests or no incident. Sandbox impact is an estimate. Missed or inconsistent model findings fall back to observe-only rules. No live detection-accuracy or false-positive rate was measured.
- The dashboard and storefront have npm lockfiles. Python pins direct dependencies and resolves transitives at install and packaging time. A fresh install can choose different transitive versions. The local responder harness is in ignored `.local/`; the saved lifecycle captures are in the source tree.
- Isolated installs passed Python dependency checks, CDK synthesis, six dashboard tests, seven storefront tests and both production UI builds under Python 3.12 and Node.js 22. The dashboard emitted a bundle size warning (about 865 kB minified, 205 kB gzip).

## AWS inventory and cost

The single stack was `UPDATE_COMPLETE`. Inventory includes two Regional REST APIs and stages, four Python 3.12 Lambdas, four DynamoDB tables (app, config, telemetry, journal), one private S3 artifact bucket, one Regional WAF ACL with its stage association and empty IPv4 set, five CloudWatch log groups, two EventBridge minute rules, one Standard state machine, one Cognito pool with a public client and two groups, and one Amplify storefront branch. Scoped IAM and API integration resources are part of the same stack. Deployed app and operator Lambda hashes matched local deployment archives. The Free plan was active. The audit did not measure the bill.

At continuous idle operation, two schedules invoke Lambda about 86,400 times per 30 days. The observed mean durations and 512 MB settings imply about 39,000 GB-seconds, or roughly USD 1/month in Lambda compute before credits. WAF adds USD 5/month plus requests through January 2027. From February 1, one protected API stage adds about USD 7.30/month plus requests at current published rates. API calls, database operations, logs, storage, Amplify traffic, Cognito use, workflow transitions and Bedrock add usage-based charges. Check actual spend in AWS Settings → Billing. [AWS WAF pricing](https://aws.amazon.com/waf/pricing/) · [AWS Lambda pricing](https://aws.amazon.com/lambda/pricing/)

## Reproduce and demonstrate

1. Install Python 3.12 and Node.js 22. Create the environment and install dependencies from the repository root.

   ```powershell
   python -m venv .venv
   .\.venv\Scripts\python.exe -m pip install -r requirements.txt -r demo_store/backend/requirements.txt
   .\.venv\Scripts\python.exe -m scripts.investigate evaluate
   .\.venv\Scripts\python.exe -m scripts.investigate evaluate-refinement --probe-local-cache
   ```

2. For an entirely local demo, start the storefront API, storefront UI on port 5173, and dashboard on port 5174 in separate terminals using the [local quick start](../README.md). Browse the synthetic store. In the dashboard, use **Saved Sandbox Eval** for candidate evidence and **Mock Lifecycle Replay** for approval, outcome and rollback examples.
3. For the deployed demo, use the six PowerShell environment mappings and read-only steps in the [operator runbook](OPERATOR_RUNBOOK.md#connect-the-dashboard). Sign in as a Cognito reader, confirm live apply is disabled, inspect metrics and recent incidents, and open the hosted storefront. An empty list is a valid outcome. Use the saved lifecycle replay for the remaining walkthrough. Keep configuration and mitigation unchanged.
