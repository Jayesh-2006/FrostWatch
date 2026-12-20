# Frostwatch implementation status

Last live mitigation demonstration: 18 December 2026; live scenario support deployment and bounded traffic verification: 19 December 2026. `FrostwatchPhase1` is `UPDATE_COMPLETE` in Sydney (`ap-southeast-2`). On 20 December the owner authorized enabling live apply for testing. A parameter-only stack update using the deployed template succeeded after renewing AWS login. `EnableLiveApply=true`, `EnableScheduledBedrock=true` and `EnableSimulationFault=false` were confirmed. The operator, responder and simulator Lambda configurations report successful updates and live apply enabled. No mitigation execution was tested during this deployment.

## Final presentation observation — 20 December 2026

The authenticated hosted dashboard showed 229 requests in a settled 60-second window, 138 failed logins, a healthy 15-second Watcher, a frozen five-minute baseline and a high-severity Bot Flood incident. The latest provisional preview showed incoming application and WAF records. The Analyst recommended Observe Only, so no approval or mitigation was executed. This browser observation establishes live detection and visibility, but the exact deployed source revision was not independently matched.

## Dashboard responsiveness and Watcher evidence - local implementation, 20 December 2026

- Live Sydney diagnostics found healthy scheduled Watcher activity with zero baseline minutes at 12:22 UTC after a long idle interval. Recent incident records from 08:24-08:26 UTC did contain detection and Bedrock findings, with roughly 68-69 seconds from observation end to incident creation. A bounded historical log sample of 230 records per source showed median ingestion lag of 4.852 seconds for application logs and 15.075 seconds for WAF logs (sample maxima 9.013 and 23.036 seconds). Recent five-hour Lambda metrics showed mean durations of 351 ms for the operator and 1,419 ms for Watcher. These were read-only diagnostics.
- Added a separate provisional recent-arrival preview and provisional chart minutes, updated by existing polls as real logs arrive. Settled summary/history windows and their coverage checks remain independent. A preview read failure does not discard settled data. Established live connections render telemetry as soon as the metrics response arrives without waiting for incident history.
- Watcher cold start retains nonoverlapping, populated, quality-checked historical candidates across sparse healthy traffic until five mutually consistent minutes are available. Allowed OPTIONS requests without app invocations no longer invalidate baseline joins; unmatched application requests and malformed/truncated evidence still fail closed. Partial log arrivals cannot establish a drop as the sole anomaly. Expired baseline minutes remain invalid.
- Pending detections expose signals and eligibility time as soon as they are reserved. The 60-second settlement, complete mitigation evidence, Bedrock call budget, deduplication, policy, approval and rollback gates remain. Settled specific hypotheses may replace a provisional signal when the same observation independently meets the detector thresholds. Fixed Analyst evidence now explicitly identifies the existing numerical validation prerequisites, addressing repeated unsupported dependency-slowdown submissions without relaxing validation.
- Local engine, sparse warm-up/preflight/flood, separated preview and stale-Watcher, model prerequisite checks and dashboard build passed. The revised frontend, backend and model prompt have not been tested against live traffic or deployed.

## Dashboard incident totals - local implementation, 20 December 2026

- The authenticated incident API still returns up to twenty recent rows and now includes a retained incident count across all index pages, excluding expired entries, plus the current UTC-day attempted model-call ledger. The count refreshes when the newest incident changes or after thirty seconds to limit reads during dashboard polling. The dashboard labels retained counts, displayed rows and daily Bedrock calls independently; older APIs without totals display unavailable values.
- The local paginated-count, cache-refresh, model-ledger and API-envelope checks passed. Backend and dashboard deployment remain pending.

## Watcher incident deduplication - local implementation, 20 December 2026

- Replaced the fixed mechanism cooldown with workload-scoped episode matching. Each acquired 15-second observation retains existing baseline and evidence gates. Matching mechanism and aggregate behavioral characteristics update a separate latest observation; new mechanisms or material behavioral differences can reserve an independent investigation immediately. Configured healthy recovery or a gap beyond the recovery interval ends continuity. The heuristic cannot identify distinct attacks with indistinguishable aggregate evidence.
- Retained the 60-second evidence settlement, deterministic IDs, four pending reservations, daily model-call cap and conditional state writes. Settled observations are compared before inference. The journal revision guard protects follow-up evidence from concurrent responder changes; original evidence, proposals, approval, active mitigation reservation and rollback remain unchanged. Recent journal entries and pending observations migrate from the previous cooldown state.
- Decisions include `NORMAL`, `NEW_ANOMALY`, `EXISTING_INCIDENT_UPDATED`, `INVESTIGATION_PENDING` and `INVESTIGATION_CAPACITY`. Stale, duplicate and insufficient-evidence outcomes remain. Follow-up observations identify their provisional or settled status.
- The local engine smoke checks passed for sustained flood deduplication, healthy recovery, independent scraping, duplicate windows, scheduled settlement, replay and Cedar policy checks. No live verification, deployment, commit or push was performed.

## Watcher baseline recovery — 20 December 2026

- Updated the existing Sydney Watcher Lambda code only. The previous deployed archive was verified against its Lambda SHA-256 and the new archive differs only in `frostwatch/watcher.py` (clearing expired baseline state). The new deployed hash is `z+BNXsNHJvBMwthNaTxOUle2Ew4G0BNJ8Caot1RsL+0=` with `LastUpdateStatus=Successful`. The Lambda configuration matched before and after; the stack artifact still points to the previous package until reconciled in a later controlled deployment. Live apply and simulation fault gates were confirmed disabled.
- The scheduled Watcher cleared the five expired entries at 07:05 UTC. The six-minute Moderate Normal Traffic run `be05a989-6e0a-4bb5-9f26-a235f9d5d4b0` completed 356/356 HTTP 200 at 0.99 RPS with zero unexpected failures. Watcher reported `normal`, and the five fresh qualifying baseline windows contained 23, 58, 60, 59 and 59 application requests, with zero failed logins, edge terminations or unjoined requests.
- At owner direction, stopped the subsequent Extreme Bot Flood run `c8e08a91-2b54-473d-af6b-c280f81ae33e` at 72.914 seconds. The simulator confirmed `STOPPED` with 279 completed attempts (111 HTTP 200, 168 expected 401, zero unexpected failures). The incident journal confirmed `e794f629-db59-571b-9445-2dc84b719dfd`, `bot_flood`, `OBSERVED`, opened at 07:12:59 UTC with rules analysis. Watcher also had a pending investigation for the 07:12:15 observation containing login failures and catalog concentration. Catalog Scraping was not started; the owner will conduct further testing. No mitigation was approved or applied.

## Operator frontend deployment — 20 December 2026

- The dashboard now supports all nine duration-based live simulator scenarios, the four deployed intensity profiles and 30–360-second durations. The six original request-count offline scenarios remain available. The interface displays the API's brief QUEUED state as STARTING, polls every two seconds with one in-flight read, sends Stop to the selected run ID, and shows elapsed time, attempted/completed requests, achieved rate and unexpected errors. Existing role and live fault gates remain enforced.
- Telemetry displays confirmed idle, pending ingestion, incomplete coverage and missing observations distinctly. Observed positive counts remain visible while coverage is pending, and explicit null rates stay unavailable. Historical charts consume settled minute records and show gaps for missing aggregates.
- The production build passed. A focused local check covered nine scenarios × four intensities, duration bounds, exact start/stop bodies, state mapping, two-second polling and the freshness labels. The existing dashboard suite had nine passing checks and one obsolete assertion requiring 15–30-second simulator polling. The test file was left as it was. The authenticated browser start/stop workflow was not rerun; backend-controlled stop was verified in the previous deployment.
- Amplify operator job 7 succeeded at 06:50:12 UTC. Public GETs to `/` and `/simulator/` returned 200, and both HTML files, JavaScript (`index-DtxRMIoC.js`, SHA-256 `2243d07a3c3f15b71dbc83e2bf02c48663f9871a463e6b642b7e362b1c4d53f9`) and CSS matched the local build byte-for-byte. The existing [dashboard](https://operator.dp6cq0pkeuztf.amplifyapp.com/) and [simulator](https://operator.dp6cq0pkeuztf.amplifyapp.com/simulator/) remain on the operator branch. This publication changed frontend assets only; the local expired-baseline Watcher fix remains undeployed.

## Storefront telemetry investigation — 20 December 2026

- At 06:31 UTC, the storefront produced seven successful application requests and fourteen WAF ALLOW records (including seven OPTIONS preflights). All seven app and fourteen WAF events were present in the owned DynamoDB telemetry table. The cart POST, gateway request ID `Iq9oJGWsywMEMeQ=`, completed at 06:31:15.759 UTC, with app ingestion at 06:31:23.534 and WAF ingestion at 06:31:32.914. The Watcher aggregate for 06:31 contained seven app requests, fourteen WAF requests and one cart addition. API Gateway stage access logging was not configured; correlation used the same gateway request ID emitted by the app and WAF. No missing request was found in this traced session.
- The deployed Operator, Watcher and telemetry ingestion Lambda code hash matched `.local/operator-simulator-telemetry-release.zip`, including the telemetry, Watcher and operator handler source. At 06:38 UTC the existing local authenticated operator handler returned HTTP 200 from the live tables, with the above 06:31 aggregate in `telemetry.minutes`. Historical chart points are settled whole-minute aggregates, populated by Watcher after the minute closes; the live summary uses a separate rolling window. The original browser poll was not captured. The observed request therefore reached the chart data source and was initially outside the completed history window.
- Amplify job 6 (19 December 20:26 UTC) remains the latest successful frontend release. The served `index-C2V8QCgu.js` SHA-256 was `F7762897537BAE3D9591EEAFF0F1FBFAF68464631C330EF86A9F946AEE809B49`. It incorrectly renders delayed or stale responses with `has_data=false` as MISSING. The corrected branch already exists in the current local formatter. The overview also hid positive counts whenever coverage was pending; the local UI now displays observed positives with incomplete coverage while withholding rates. No change to window or buffer timing.
- Watcher was healthy with `insufficient_evidence`, yet its five stored healthy observations ended on 19 December at 16:13 UTC, beyond the 7,200-second aggregate TTL. The baseline was already excluded from detection, but the early return retained stale entries in the state reported by health. The local Watcher now clears those expired entries. Sparse traffic still needs the configured warm-up evidence. All changes are local and deployment requires approval.
- Focused verification passed for the expired-baseline warm-up and a delayed response with the reported 51-second observation delay. The current formatter returned DELAYED with `has_data=false`. The dashboard production build passed with the existing Vite chunk-size warning, generating `index-B-kvn6w9.js`. No AWS deployment or traffic generation was performed.

## Controlled simulator deployment - 20 December 2026

- CDK synthesis passed. The reviewed CloudFormation change set for the existing Sydney stack completed successfully. The synthesized and deployed templates differed directly only in the Operator environment/policy and Simulator timeout/policy; dependency-linked changes referred to existing named resources. No resource additions, deletions or direct trust/schedule changes. All five backend functions reported successful updates with the same verified package hash. Live apply and simulation fault gates remained disabled.
- One severe bot-flood run (120-second cap, 3 RPS target) was started through the authenticated local AWS operator session using the shared backend request handler. It entered RUNNING 0.37 seconds after reservation and acknowledged in 1.16 seconds. Stop transitioned STOPPING to STOPPED within 0.39 seconds after roughly 90 seconds of traffic. 264 attempted and completed requests, 105 HTTP 200 and 159 expected HTTP 401, 0 unexpected failures, 2.93 achieved RPS.
- Watcher remained healthy. Before and after the run, telemetry confirmed IDLE. A transition returned delayed with has_data false and pending_idle_confirmation rather than false FRESH or MISSING. One settled window showed 102 application and 102 WAF records with all 102 matched; an adjacent-boundary window showed 180 application and 176 WAF records with all application records matched and no unjoined application allows. Observed app receipt lag median about 5 seconds, WAF median about 15 seconds, maximum about 24 seconds. No observed incomplete snapshot was classified fresh.
- No new incident journal record was produced. The stored baseline ended on 19 December at 16:13 UTC, older than the two-hour aggregate TTL, so the existing Watcher warm-up gate withheld detection. No additional baseline or attack scenario was run. Final state: zero active incidents, zero fault delay, degraded mode false, confirmed idle. The hosted frontend was not republished in this stack deployment. No live mitigation, commit, or push.

## Simulator and telemetry reliability - local implementation, 20 December 2026

- The simulator API reserves one run and invokes the existing simulator Lambda directly with its exact ID. The original six request-count payloads and offline mode remain accepted. The live duration API provides nine scenarios, four intensity profiles, 30-360 second runs, progress and cooperative Stop. The simulator uses pooled bounded HTTP requests, one-second progress/control checks, and the existing fault restoration guard. Scheduled simulator invocations are recovery-only.
- The planned storefront stage remains 5 RPS with burst 10; profiles target up to 4 RPS, 16 in-flight requests and 1,440 attempts. Application CloudWatch reads now filter structured request events before the 2,000-record/source investigation cap. The six-minute investigation therefore permits about 5.55 request records/s theoretically; other traffic and service lag reduce usable headroom.
- Dashboard telemetry uses padded ID joins, per-source and matched-pair receipt lag, direct-log lower bounds, explicit pending/incomplete coverage, and bounded idle alignment. The historical collector revisits the preceding minute. Watcher scheduling, detection thresholds, IAM trust and mitigation replay/approval/rollback policy are unchanged. Operator permission to invoke the existing Simulator and journal attributes for progress are the scoped stack changes.
- Focused local checks with fake SDK/HTTP responses passed validation, immediate dispatch, scenario generation, bounded request execution and stop, adjacent-window correlation, lag arithmetic, pending/incomplete coverage, idle alignment, and preflight handling. Python compilation and dashboard TypeScript checking passed. Local CDK synthesis was stopped after the dependency import stalled; deployment template synthesis remains unverified. No live traffic, deployment, commits or pushes were made. Deployed timing, actual source coverage, capacity, and the latest frontend artifact remain unverified. See [simulator API](SIMULATOR_API.md) and [telemetry contract](TELEMETRY_API_CONTRACT.md) for the frontend handoff.

## Local dashboard telemetry preparation and handoff docs — 19 December 2026

- Prepared the local operator dashboard for near-real-time monitoring without modifying backend code, CDK/infrastructure, WAF rules, Bedrock budget, simulator attack logic, or the live Sydney deployment. Changes remain **local and undeployed** (not committed or pushed).
- Authored [TELEMETRY_API_CONTRACT.md](TELEMETRY_API_CONTRACT.md) (reusing existing endpoints with additive optional fields for freshness, Watcher status, WAF vs app separation, permanent vs dynamic rule ownership, endpoint breakdown, and active incident/mitigation status) and [INTEGRATION_TEST_PLAN.md](INTEGRATION_TEST_PLAN.md) (16 end-to-end checks, wall-clock latency measurement methodology, safety gates, and separate-IP requirements).
- Updated `dashboard/` to poll every 3 seconds with non-overlapping guards checked prior to token refresh, parallel snapshot fetches, `AbortController` cancellation on sign-out/expiry/unmount/incident switch, HTTP 429 backoff while preserving last valid telemetry/charts, explicit telemetry freshness and Watcher status indicators, separated WAF and application KPIs/charts, permanent vs dynamic rule display, 6 distinct incident lifecycle stages (Investigation, Safety Evaluation, Approval, Mitigation, Verification, Rollback), and per-action loading/digest-consistency checks on Approve/Reject controls. The `/simulator` route remains separated with zero simulator links or controls on `/`.
- Verified locally with `npm --prefix dashboard test` (10/10 pass, including the updated live/offline simulation validation test and new freshness/rates/429/abort tests) and `npm --prefix dashboard run build` (`tsc -b && vite build`, zero errors, byte-identical `dist/index.html` and `dist/simulator/index.html`). Non-blocking Vite chunk-size warning remains.
- **Unverified locally / blocked pending backend update:** Live 3-second polling against the deployed API Gateway (`throttling_rate_limit=5, burst=10`), rolling 60-second telemetry, 15-second Watcher execution, `watcher_health` metadata, `waf_rules` permanent/dynamic split, and end-to-end live integration tests require Codex's backend deployment and explicit owner authorization.

## Live scenario support and route verification — 19 December 2026

- The reviewed CloudFormation update reused the deployed template and updated the existing operator package. The 54 previewed changes had no additions or removals and no protected resource replacements. All four Lambda functions reported successful updates with the same verified code hash. Amplify operator job 3 succeeded; the existing app, branch, Cognito and routes were retained.
- [Operator dashboard](https://operator.dp6cq0pkeuztf.amplifyapp.com/) renders telemetry and incident investigation. The [dedicated simulator](https://operator.dp6cq0pkeuztf.amplifyapp.com/simulator) renders the Traffic Simulation Console and six scenario choices. Verified both via a fresh browser tab, client navigation and full reloads. `/simulator` resolves to `/simulator/` on direct load. Both HTML responses and the shared JavaScript asset matched the local build byte-for-byte. The [storefront](https://demo.d3j5miak3mnth6.amplifyapp.com/) returned HTTP 200.
- The subsequent frontend-only Amplify job 4 removed the Dashboard/Simulator navigation switch. Fresh deployed browser checks confirmed no simulator links or controls on `/`, and all six scenario choices on the directly accessed `/simulator/`. No backend update or live traffic run was initiated for this publication.
- Live traffic used the authenticated hosted simulator, registered workload, existing caps of 100 requests, 4 RPS and concurrency four. The following runs completed on 19 December UTC, with no WAF rules, no live apply and no fault injection.

| Scenario | Hosted result | Watcher result |
|---|---|---|
| Normal | 12/12 HTTP 200 at 2 RPS (15:30) | No scenario-specific incident recorded |
| Genuine surge | 48/48 HTTP 200 at 4 RPS (15:31) | `genuine_surge`, `request_surge`, observed |
| Bot flood | 48/48 expected HTTP 401 at 4 RPS (15:32) | `bot_flood`, `request_surge` and `login_failures`, observed |
| Catalog scraping | 48/48 HTTP 200 at 4 RPS (15:33) | `scraping`, `request_surge` and `catalog_concentration`, observed |
| Slow dependency | Available when fault gate enabled; historical live lifecycle verified on 18 December | New run deferred at owner direction |
| Mixed incident | Available in deployed simulator; locally checked | New run deferred at owner direction |

- The 12-call UTC daily Bedrock allowance had been exhausted before testing. The three detected scenarios used the rules fallback and selected observe only. The deployed Watcher now skips Bedrock on isolated `request_drop` observations to preserve the existing allowance. No independent genuine shopper traffic was available, so source-IP WAF collateral validation, approval, enforcement and rollback were not exercised.
- Fault restoration was checked locally against the version, exact simulation owner, no active mitigation owner and degraded-mode guard. The proposed temporary fault-gate change set was deleted without execution when the owner stopped further runs. Final readback confirmed both gates false, zero WAF rules, zero catalog fault delay, degraded mode false, no active incident and the final scraping run completed.

## Hosted multi-user operator integration — 19 December 2026

### Successful deployment and route separation

After the earlier `10:00:49 UTC` rollback recorded below, the stack update completed at `2026-12-19T10:28:48Z` (`15:58:48 IST`) with status `UPDATE_COMPLETE`. Read-only AWS inspection confirmed:

- **Amplify apps (2):** `frostwatch-demo-dashboard` (`dp6cq0pkeuztf`, branch `operator`, initial publish job `1` `SUCCEED` at `16:02:14 IST`) and `frostwatch-demo-storefront` (`d3j5miak3mnth6`, branch `demo`, job `1` `SUCCEED` on 17 December). No separate simulator Amplify app exists.
- **Dashboard & Simulator routes (same Amplify host):**
  - Operator Dashboard: `https://operator.dp6cq0pkeuztf.amplifyapp.com/` (monitoring, telemetry, incident investigation, approvals, rollback, and offline replay modes).
  - Dedicated Traffic Simulator: `https://operator.dp6cq0pkeuztf.amplifyapp.com/simulator` (reuses the same `TrafficSimulatorPanel`, Simulator API, Cognito PKCE client, and `dist/simulator/index.html` static build fallback because the Amplify app has no custom rewrite rules).
- **Lambdas (Python 3.12):** `frostwatch-demo-operator`, `frostwatch-demo-watcher`, `frostwatch-demo-responder`, and `frostwatch-demo-simulator` share package SHA-256 `hIzcVMO3f04Q9CEREBGHYeEXvR8OfpVnu8MTjSG90Eg=`. `frostwatch-demo-app` remains unchanged.
- **Operator REST API (`7ys8ea14gc`, stage `operator`, deployment `njqby3`):** All 11 routes and `OPTIONS` preflights are deployed, including `/workloads/{workloadId}/simulations`, `/workloads/{workloadId}/simulations/{simulationId}`, and `/workloads/{workloadId}/simulations/{simulationId}/stop`.
- **Schedules, workflow & WAF:** Watch, Cleanup, and Simulation EventBridge rules are all `ENABLED` (`rate(1 minute)`). Step Functions `frostwatch-demo-response` (`STANDARD`) is `ACTIVE`. Regional WAFv2 `frostwatch-demo` defaults to `Allow` with `0` rules.
- **Cognito (`ap-southeast-2_JQiBdu6gE`):** Public client `1bb5qsi8e07jjktr1ln8bboebg` uses OAuth `code` + S256 PKCE (`openid aws.cognito.signin.user.admin`), callback & logout `https://operator.dp6cq0pkeuztf.amplifyapp.com/`, access/ID tokens 15 minutes, refresh tokens 60 minutes, groups `readers` and `operators`. Only one user exists: `demo-operator` (`operators`, `FORCE_CHANGE_PASSWORD`).
- **Remaining limitations:** Both `EnableLiveApply` and `EnableSimulationFault` remain `false`; `flood`, `scrape`, and `mixed` remain offline-only; no separate teammate `readers` or second `operators` Cognito accounts are provisioned yet; the backend stores only the current/latest simulation per workload; Cognito tokens stay in memory (a full page reload or new tab requires signing in again, while in-app navigation preserves the session); and no live browser login, multi-user polling, or traffic simulation execution tests have been run yet.

### Earlier deployment attempt and verified rollback (historical)

The reviewed update began at 09:58:05 UTC. CloudFormation accepted the request, then failed to create the Amplify dashboard, simulator API resource, IAM role and log group. Each reported “The security token included in the request is invalid”. At 10:00:49 UTC the stack reached `UPDATE_ROLLBACK_COMPLETE`. The change set has been consumed. The hosted dashboard and simulator routes are unavailable. A direct deployment remains a proposal requiring approval. See the [deployment investigation and recovery options](BROWSER_DEPLOYMENT.md#rollback-verified-on-19-december-2026).

All 147 pre-update physical IDs and all original outputs matched. All four Lambda hashes, apply settings, fixed Watcher strategy, API deployment IDs, WAF association and four active table ARNs matched the baseline. The workload retained zero delay, degraded mode off and no active mitigation or configuration owner. No simulator was deployed. Post-rollback storefront and health checks returned 200. A temporary reader saw six telemetry minutes and incident list/detail, while anonymous and ID-token requests returned 401 and reader pause returned 403. The reader was deleted. A 12-minute CloudWatch sample spanning the update and rollback reported 12 Watcher and 11 Responder invocations with zero Lambda errors and throttles. The response workflow was active. No live fault or mitigation was exercised.

- Added the [browser simulator API contract](SIMULATOR_API.md) before implementation. Antigravity owns dashboard UI and the hosted Cognito flow. Existing readers can monitor and operators can start/stop a shared simulation. The simulator is restricted to the registered workload, caps each scenario, and serializes runs across users with conditional journal updates. Offline fixtures remain outside live telemetry.
- Local infrastructure now defines the hosted operator Amplify app, existing Cognito client's exact callback/logout URLs, authorized API routes and CORS, plus one small scheduled simulator worker. Browser fault injection has its own disabled-by-default gate and an owned restoration marker. The existing cache responder cannot take ownership of a simulator-owned fault. Live apply remains off. See [browser deployment and integration instructions](BROWSER_DEPLOYMENT.md).
- Direct Sydney inspection confirmed the Free plan, `UPDATE_ROLLBACK_COMPLETE`, the original stack-managed artifact key, and the identical deployed hash of `.local/operator-slow-review.zip` on all three operator functions. The actual Watcher remains fixed and all gates for live apply are false. Fresh CloudFormation drift detection failed with internal failures across the existing stack; its drift status is unknown. Historical update events still report invalid delegated security tokens. The frozen deployment was preserved, with no change set executed, no live fault test, and no live mitigation enabled.
- Local checks exercised Cognito-claim handling with synthetic principals, read/write group separation, workload and run lookup, scenario caps, disabled fault gate, offline-only restrictions, conflict/cancellation response handling, and all six offline fixture generators. Mocked HTTP/config checks covered fixed destination, 2 RPS pacing, cancellation, progress, fault ownership, idempotent restoration and expired-worker cleanup. No live fault was injected. The operator package was rebuilt using the exact frozen Lambda dependency archive and validated for ZIP integrity and source equality.
- CDK synthesis produced 173 resources. Comparison with the actual deployed template showed 27 new logical resources, one removed superseded API deployment and ten modified logical resources. The existing protected workload tables, WAF, REST APIs, Cognito pool/client/domain and storefront app/branch retain their logical IDs. Static checks verified all seven simulator methods (including unauthenticated CORS preflights), authorizer scopes, callback/logout wiring, fixed worker binding and disabled gate defaults.
- The pre-execution preview reported 27 additions, 45 modifications and one superseded operator API deployment removal. Only Lambda permissions had conditional replacements. The proposed flags were `EnableLiveApply=false`, `EnableSimulationFault=false` and `AnalystStrategy=fixed`. Private evidence is in `.local/browser-change-set.json`, `.local/browser-predeploy-baseline-minimal.json` and `.local/browser-deployment-result.json`.
- Antigravity's in-progress dashboard integration consumes the documented simulator endpoints, fault-gate health field and Cognito build variables. The frontend production build (`tsc -b && vite build`) passed, with a non-blocking Vite large-chunk warning. The build is a local compilation check; the final hosted build requires the deployed Amplify/Cognito output settings.
- The frozen AWS operator API returned 204 for preflight, 401 for anonymous and ID-token requests, 403 for an ungrouped user and reader mutation, 200 for authorized health, six minutes of telemetry, incidents and an existing incident detail, and 404 for an unknown incident. The storefront health returned 200. Two separately authenticated temporary Cognito users (reader and operator) also concurrently received 200 and six live telemetry minutes for the same workload. All three temporary accounts were deleted with invitations suppressed. These are live checks of the existing deployment. Hosted PKCE login, new simulation endpoints/status, real traffic from the browser and multi-user controls remain pending CloudFormation reconciliation and frontend integration.

## Final live demonstration and deployment

- The fixed two-turn Nova Micro Analyst correctly identified the controlled slow dependency with confidence 0.80. Cedar permitted a catalog-only, 300-second cached-read action and the human approved the exact digest through the loopback operator backend. Actual application p95 fell from 417.736 ms to 102.355 ms (75.5%), with 13 cached reads, three successful shopper probes and zero server errors. The responder recorded recovered and then verified automatic TTL rollback. Health and catalog returned HTTP 200 after restoration. See the [sanitized live report](LIVE_DEMONSTRATION.md).
- Fresh CDK synthesis produced 147 resource definitions. The private 84,080-byte template is retrieved by CloudFormation using a short-lived SigV4 presigned GET; public access blocks, encryption and TLS policy remain intact. The reviewed change set had 37 modifications and no additions, removals or definite replacements.
- Three CloudFormation executions rolled back with invalid delegated security tokens on the Lambda updates, including a Toolkit execution. No existing CloudFormation execution role was available. With explicit owner authorization the same reviewed package was updated directly on the three existing operator Lambdas using current revision IDs, and the Watcher was configured for the fixed strategy. Their code hashes matched and all reported successful updates. No storefront, data, permissions, schedules or infrastructure provisioning changed.
- **Remaining drift:** CloudFormation is `UPDATE_ROLLBACK_COMPLETE` with its previous package and no strategy parameter. The actual three functions run the reviewed package; the actual Watcher selects fixed Nova Micro. Both the stack parameter and all actual live-apply environment gates are false. A future update requires resolving the CloudFormation delegated-token failure and reviewing reconciliation against the actual deployed state. The direct update was a scoped hackathon exception.
- The local dashboard uses the existing AWS session via a loopback-only service, with exact-origin mutation checks and the same decision journal. Live reads returned HTTP 200, non-local mutation origins returned 403, and an exact approved action completed the live lifecycle. A demo Cognito identity was previously provisioned but was unused for the successful run. The existing public operator API remains protected and apply-disabled; removal of obsolete AWS authentication resources is deferred until a reviewed stack update is possible.
- Adaptive investigation remains an experimental selectable strategy. Latest refinement produced one partial diagnosis and no complete model diagnoses across two reused cases; it did not establish incremental quality or mitigation availability. The successful live run used fixed Nova Micro only. No additional evaluation was performed to establish general accuracy.

## Adaptive incident investigation

The local scheduled runtime code uses the adaptive Strands Analyst with the existing Nova Micro model ID. Nova Lite and the previous fixed two-turn Analyst remain selectable through the evaluation CLI. The adaptive Agent receives a compact numeric summary and competing hypotheses. It can request traffic history, registered-route behavior, dependency health and WAF correlation/coverage from the already collected capture and healthy baseline. A structured submission ends the turn. The exact delivered aggregate projection and distinct query names are recorded; raw events, identifiers and simulator labels are excluded.

| Budget | Current adaptive setting |
|---|---|
| Model | At most four attempted model calls, 1,500 output tokens per call |
| Tools | At most six permitted tool calls, including submission; repeated or invalid requests terminate the investigation |
| Evidence | At most 6,000 characters per delivered payload and 12,000 total; the SDK projected input ceiling is 8,000 tokens per model call when available |
| Time | At most 42 seconds per investigation; scheduled execution additionally reserves 25 seconds of remaining Lambda time for response preparation. The model uses one SDK attempt with two-second connection and eight-second read timeouts. Calls are gated by remaining time, including margin for the bounded journal reservation. |
| Scheduled daily allowance | At most 12 attempted calls per UTC day, via conditional journal reservations before each model turn. The previous daily record's two-call reservations remain charged. Unused turns require no reservation; an attempt reserved before a timeout remains charged. |

The adaptive model submits assessments, short comparison IDs, reasons, overall confidence, uncertainty and abstention. Python checks the delivered measurements, their direction and completeness, then derives the diagnosis, severity, references and limitations. See the [incident contract](INCIDENT_CONTRACT.md). Invalid hypotheses are withheld independently. Malformed findings, no valid hypotheses, exhausted budgets and timeouts fall back to rules. Diagnostic sufficiency remains separate from confidence and mitigation eligibility.

### Submission refinement and Nova Micro regression, 18 December 2026

**One partial model diagnosis, zero complete model diagnoses across two reused cases.** Flood ended with `content_filtered` before submission and rules correctly identified the flood. Mixed submitted a valid structure. The flood component passed. The model treated login failures as counterevidence to scraping, claimed a slowdown despite falling latency and omitted the demand citation. Only login drafts were generated. All three failed synthetic replay eligibility. Both incidents remained observed.

The adaptive-only run used six of eight permitted attempts, 17,748 input tokens, 825 output tokens and 12.000 seconds of summed investigation time. There were eight evidence reads. The saved fixed and rules-only results supplied the comparison. The [evaluation report](ADAPTIVE_ANALYST_EVALUATION.md#submission-refinement-regression) details the replay, new results and recommendation. The two unused attempts were left unused. No model switch, expanded evaluation, deployment, infrastructure change, workload traffic or mitigation occurred. The owned Sydney stack reported live apply disabled.

**Verified locally with the installed Strands SDK and stubbed Converse responses**

- A straightforward flood submitted a supported diagnosis in one turn from the initial evidence. A mixed incident used three turns and five distinct queries, retrieved minute history and retained two supported hypotheses with exact aggregate measurements. Explicit abstention withheld changes even with high reported confidence.
- Independent validation retained a valid flood assessment while withholding unsupported slowdown and a fabricated scraping reference. Unretrieved references, invalid overall findings and conflicting evidence without grounding failed closed.
- Repeated and invalid tool requests, submission combined with retrieval, excessive tool calls, four-call exhaustion, rejected daily reservations, elapsed-time and evidence-size limits, SDK timeout, projected input ceiling and unreserved transport were checked. Local journal doubles verified legacy-day accounting, the 12-call maximum, UTC reset and conditional conflict denial.
- Identical offline evidence reached the three-strategy comparison interface. The prior fixed two-turn flow completed under SDK stubs. In earlier verification, all 16 existing rules-only scenarios retained their classifications, and the core-engine regression script, existing response smoke harness (including all 13 zero-write denial cases) and dashboard typecheck/six tests passed.

```powershell
python -m scripts.check_analyst
python -m scripts.check_engine
python -m scripts.investigate evaluate
python -m scripts.investigate evaluate-refinement --probe-local-cache
```

The original local verification established a proposed comparison of rules, the fixed Analyst and adaptive Micro on two held-out scenarios using the [incident contract](INCIDENT_CONTRACT.md#run-locally), with a maximum of 12 model attempts and 16,400 output tokens. The SDK input limit is a projected ceiling, rather than an exact measured token bound. That local verification made no live Bedrock calls, AWS writes, deployments, live traffic or mitigations. The AWS Toolkit documentation connection failed its startup handshake; the local Bedrock skill and pinned SDK source were used for reference. Live evaluation results are recorded below. Live Lambda timing remains unverified. Nonstreaming requests rely on SDK timeouts; pathological network delays cannot be preempted by the local checks. The investigation is restricted to the existing capture and healthy baseline, and abstains when those observations cannot resolve competing explanations.

## Original controlled Nova Micro evaluation — 18 December 2026

The authorized Sydney comparison used 12 attempted Converse calls in total (eight initial, four diagnostic). Free plan active, USD 138.03 available at preflight; Nova Micro availability and authorization confirmed. The owned stack was `UPDATE_COMPLETE` with `EnableLiveApply=false`. Both held-out cases triggered the Watcher. Rules correctly classified flood and mixed flood/scraping. The fixed Analyst completed one validated mixed finding, falling back on flood. Adaptive retrieved four evidence views per case but both findings fell back: flood had invalid measurement references and mixed omitted required hypothesis limitations. Bounded diagnostic replay reproduced the failures. The adaptive workflow did not demonstrate incremental diagnostic value, valid early completion or improved mitigation availability on these cases. No change passed sandbox validation; six fixed-strategy rate drafts were synthetic estimates only. The conditional eight-case expansion was withheld after the failed smoke gate. No prompt, engine, scheduled allowance, infrastructure or live apply changes were made.

The [controlled evaluation report](ADAPTIVE_ANALYST_EVALUATION.md) includes per-case classifications, validation failures, trace examples, token usage (30,229 input and 4,849 output), elapsed time, limitations and reproduction artifacts. No store traffic, enforcement or measured recovery occurred.

## Core engine reliability and mitigation comparison

Implemented the approved changes to the local engine and scheduled-runtime source. Existing evidence retention, read limits, model budget, Cedar authorization, exact proposal approval and response lifecycle are preserved.

| Change | Local verification |
|---|---|
| Complete transient replay | The joined WAF-shaped fixture retained 232 observations over six minutes, including 81 in the observation minute. Every persisted sample remained capped at 20. Mocked persistence excluded transient scope, source key and edge time. Missing rows, missing joins and source truncation prevented rate drafting and validation. Synthetic grouping remained ineligible for WAF clearance. |
| Consistent scope | Checked the existing WAF rule shape against the shared matcher for exact paths, catalog descendants, login descendants, stage-prefixed variants and incorrect HTTP methods. Adding 24 excluded login requests did not change rate alternatives, scoped replay count or estimated suspicious reduction. |
| Candidate comparison | Generated 10, 17 and 24 request-per-minute alternatives on the same mock joined traffic. Estimated suspicious reductions were 26/46, 12/46 and 1/46 respectively, with 0/11 scoped legitimate disruptions and zero affected unknowns for each. Selected 10 requests/minute. Reversing candidate and result order preserved selection. A shared source triggered collateral rejection. The mocked scheduled entry point used the selected ID even after drafts were reordered. Supported cache relief has explicit preference over traffic restriction when both mechanisms are eligible. |
| Detection reliability | Six consecutive flood minutes remained anomalous with a frozen baseline; the first and sixth triggered investigation, with cooldown between them. Two clean minutes enabled recovery and the baseline resumed gradual adaptation. A distinct scraping signal triggered despite recent login investigation. Duplicate and stale windows, truncated evidence, and streak resets were checked. |
| Cache and safety | A local cache fixture used all 24 catalog observations while preserving the isolated-probe denial. The existing response smoke harness passed exact-digest approval, conditional writes, ownership, resolution, TTL cleanup and rollback. All 13 denial cases caused zero mocked target writes. Additional local checks passed interrupted apply and drift escalation. |

Both local and scheduled investigation paths now maintain a bounded healthy-minute baseline and mechanism cooldown state. The scheduled path persists only aggregate Watcher state with a refreshed expiration matching the existing aggregate retention interval. A long collection outage requires warm-up again. The model still receives its existing evidence blocks and is not invoked on normal or insufficient-evidence observations. Optional incident fields expose replay completeness, actual baseline windows, streaks and selection rationale while preserving the version 1 dashboard contract.

**Local reproduction**

```powershell
python -m scripts.check_engine
python -m scripts.investigate evaluate
python -m scripts.investigate evaluate-refinement --probe-local-cache
```

All six original scenarios and ten refinement scenarios preserved the expected rule-based classifications and observe-only behavior, with zero Bedrock calls. The focused checks used mock joined application/WAF observations and a mock validated model finding to exercise promising candidates. The cached-read probe used the isolated storefront repository. Dashboard TypeScript checking and all six existing dashboard tests passed with the additive contract fields. These are local results, not measured deployed enforcement or verified live recovery.

Remaining limitations: source read caps and late log delivery can still prevent a complete replay. Rate replay remains an approximation and the existing conservative legitimate-proxy and unknown-impact gates remain. Cold-start history assumes the warmed observations are healthy; a sustained change freezes adaptation until clean observations resume, and low-traffic workloads can still lack evidence. The Analyst's investigation tools and inference budget are unchanged. No AWS resource, live configuration, deployment, live apply setting, storefront or closure report was changed.

## Final integration audit

See the [closure report](CLOSURE_REPORT.md) for the current deployment, verified evidence, known limits, costs and exact demonstration steps. The local dashboard now includes Cognito hosted sign-in, read-only telemetry and incident views, and exact-digest operator controls. The audit fixed callback handling, disconnect and polling races, incident selection and the localhost port contract. The existing AWS deployment remains in service with live apply disabled. Live incident detail on a stored incident, successful operator writes and real mitigation recovery remain unverified.

## Milestones and historical evidence
| Batch | State | Evidence |
|---|---|---|
| P1.0 | Verified live | Toolkit and local `winterhack` session returned the expected project identity. Selected Region `ap-southeast-2`. The AWS plan was `FREE` and `ACTIVE` with USD 98.21 remaining at preflight. IAM simulation with Sydney request context allowed the relevant actions. `amazon.nova-micro-v1:0` returned a successful Converse response with a maximum of eight output tokens. |
| P1.1 | Verified live | Python CDK synthesized and CloudFormation created and updated `FrostwatchPhase1`. The placeholder returned six HTTP 200s. WAF association, logging, metrics, and telemetry TTL were verified. |
| P1.2 | Verified live | Antigravity’s backend is packaged behind an AWS request-correlation adapter. The supplied CLI seeded eight products and four fixture users in DynamoDB. Live smoke covered health, catalog and detail, CORS, login, cart read/add/remove, simulated checkout, protected config routing, and cached catalog. Amplify job 1 succeeded. The hosted page displayed products and reported the API online. |
| P1.3 | Verified live for read traffic | Six normal placeholder, eight flash demo API, and five controlled slow catalog requests returned HTTP 200. The slow smoke applied a 350 ms catalog delay and restored delay and degraded mode to `0` and `false` at config version 5. Flood, scrape, and mixed profiles produce offline fixtures, with evaluator truth in a separate file. |
| P1.4 | Verified live | The fixed demo window contained 25 app requests and 29 WAF allows. All 25 app requests joined to WAF, with four additional WAF-only allows. The collector persisted minute aggregates and bounded samples. |
| P1.5 | Verified locally | Five-minute median baseline, anomaly gates, evidence blocks, SQLite deduplication and cooldown. The minute scheduler runs as a local CLI process. |
| P1.6 | Verified with live Bedrock, quality gaps remain | Strands retrieved fixture evidence and accepted three structured findings in the final run. Two inconsistent outputs fell back to rules. The model recognized the flood in mixed traffic and left the scraping hypothesis tentative. |
| P1.7 | Verified locally | Scoped rate-limit and cached-read candidate catalogue, observe option, parameter checks, and [operator dashboard schema](INCIDENT_CONTRACT.md). |
| P1.8 | Verified locally | Timestamp-aware rate replay, scope and collateral checks, and an isolated storefront cache probe. Sandbox results accompany incident drafts. Live WAF and cache validation were not exercised. |
| P1.9 | Verified locally with Cedar | Static guard, deny-by-default evaluation, immutable approval digest and expiry, and final rechecks. Unsafe scopes, fixture/synthetic provenance, uncertain impact, policy errors and stale prerequisites denied. |
| P1.10 | Implemented and verified with mocked AWS calls | Scoped regional WAFv2 and versioned DynamoDB cache adapters, durable local snapshots, conditional writes, one active mutation per workload, and duplicate-call protection. Live enforcement remains unverified. |
| P1.11 | Verified in isolation | Measured before/after comparison, deterministic incident report, propagation and verification deadlines, TTL cleanup, and owned rollback. Failure paths cover ambiguous apply, regression, insufficient evidence, and config drift. |
| P1.12 | Deployed, execution verified in isolation | DynamoDB journal and conditional workload leases, Step Functions Standard approval callback, EventBridge verification and cleanup, and persistent pause and expiry. Local response checks include approved apply, rejection, rollback, drift and interrupted apply. |
| P1.13 | Backend deployed, dashboard integrated locally | Cognito access tokens, reader and operator groups, exact localhost CORS and the browser PKCE flow. Amplify hosts the storefront. |
| P1.14 | Read-only deployment and local matrix audited | Six offline controls, two five-scenario refinement suites, isolated orchestration and bounded Sydney connectivity. Live apply remains disabled. Architecture and feature review belongs to the project owner. |

## Operator closeout

- The local rules run classified the 72-request flash fixture as genuine surge, the two 72-request abuse fixtures as bot flood and scraping, the 24-request slow fixture as a dependency failure, and the 72-request mixed fixture as mixed. The 24-request normal fixture produced no anomaly. All anomalous rule-only results were observe-only. Both five-scenario refinement suites preserved these classifications with zero Bedrock calls.
- The existing isolated responder harness passed WAF and cached-read apply and recovery, approval rejection, duplicate apply, stale binding, expiry and pause gates, owned cleanup, interrupted apply, inadequate evidence, and `NEEDS_REVIEW` on rollback drift. Its WAF, DynamoDB config, and CloudWatch inputs were mocked.
- A local DynamoDB emulator exercised HTTP authorization, the disabled live gate, digest mismatch and rejection, repeat approvals, persisted state across journal recreation, worker leases, pause, and owned restoration. A mocked Step Functions callback exercised the stored decision and apply/verification worker through measured resolution.
- AWS Toolkit verified the expected Sydney stack and current Free plan, Nova Micro availability, and simulated permissions for the planned service operations. The project has ten regional Lambda concurrency slots, so worker serialization uses durable conditional leases. Scheduled inference is capped at 12 Nova Micro calls per UTC day.
- The [operator runbook](OPERATOR_RUNBOOK.md) contains the integration handoff, controlled demonstration and restoration procedure, and estimated ongoing costs.

### Deployed read-only checks

- The existing Sydney stack added the operator REST API, Cognito user pool and hosted sign-in, operator/watcher/responder Lambdas, incident journal, Standard response workflow, and collection/cleanup schedules. The reviewed change set removed no resources. Live applies were disabled.
- CORS preflight returned 204. API Gateway rejected missing and ID tokens with 401. The API rejected an authenticated user without a group and a reader calling pause with 403. An authenticated reader received 200 on health, metrics, and incident listing, and 404 for an unknown incident. The temporary reader was deleted.
- The scheduled Watcher delivered a six-minute capture bounded to the owned CloudWatch sources. The hosted Cognito PKCE sign-in page, Amplify storefront, and workload health each returned 200. The private cache probe found the owned workload snapshot and did not confirm a fresh cached read at the time of the check.
- After the verification-slot update, the deployed responder hash matched the reviewed archive and the Standard state machine was active. The ACL still contained zero rules. The storefront config stayed at version 5 with zero injected delay and degraded mode off. There was no live incident detail to inspect. Local and fixture replays supply the positive lifecycle cases.

## Checkpoint verification

- Installed the pinned Python requirements, including Cedar, under Python 3.12 in a clean Git index export. Both UIs installed from their committed npm lockfiles and built successfully under Node.js 22. The dashboard build emitted a chunk-size warning.
- Passed five dashboard tests, seven storefront API tests, the six-scenario offline evaluation, and both five-scenario refinement suites with the isolated cache probe. The local storefront returned healthy status and eight synthetic products.
- Re-ran the existing local responder harness against the exported source. Mock targets covered approval, idempotent apply, measured recovery, expiry, rollback, and drift. The harness remains in `.local/`. The committed dashboard ships the six sanitized lifecycle replay cases for offline viewing.

## Deployment record
- **AWS project and Region** — Frost Watch, `ap-southeast-2`, profile `winterhack`. Use `python -m scripts.stack outputs` for resource IDs, endpoints, and bindings.
- **Mechanism** — Python CDK with a CloudFormation change set under the authenticated project role. Inline placeholder code and a private stack-owned asset bucket avoid a project-wide bootstrap. Initial deploy and demo update succeeded.
- **Owned resources** — Regional API Gateway REST API and `demo` stage, Python 3.12 Lambda and scoped execution role, app/config/telemetry DynamoDB tables, private S3 artifact bucket, WAFv2 regional ACL and empty IPv4 set, CloudWatch app and WAF log groups, and Amplify Hosting app and `demo` branch. Each log group retains events for one day. The API stage is capped at 5 requests per second with a burst of 10.
- **Enforcement** — The associated WAF ACL has a default allow action and zero active rules. This phase verified telemetry and left mitigation changes for the later approval workflow.
- **Operations** — The [README](../README.md) contains the environment setup, deploy, seed, publish, smoke, telemetry, and teardown commands. The CloudFormation stack remains active until explicitly destroyed. Check current credits in [AWS Settings](https://settings.aws.com/).

## Live telemetry evidence

Window `2026-12-17T09:41:00Z` to `09:43:00Z`, re-read at `09:43:57Z`.

```powershell
python -m scripts.telemetry --minutes 2 --end '2026-12-17T09:43:00+00:00' --persist
```

| Observation | Result |
|---|---:|
| App requests and joined WAF observations | 25 of 25 |
| WAF allows across the same window | 29 |
| Combined observed request count | 25 |
| App 4xx / 5xx | 0 / 0 |
| Application p95, 25 latency observations | 382.602 ms |
| Dependency p95, 22 latency observations | 378.453 ms |
| Cart additions / simulated checkouts | 2 / 1 |
| Request samples / persisted DynamoDB items | 25 / 4 |

The p95 values describe this small smoke window, which includes the deliberate slowdown. The independent CloudWatch `AWS/WAFV2` `AllowedRequests` metric reported 6 and 23 for the two minutes. A consistent DynamoDB read confirmed 20 requests and 20 expiring samples for `09:42Z`. The collector exposes source coverage and read caps. Unjoined WAF `ALLOW` rows affect edge counters and leave the observed request count unchanged. Raw WAF data remains in its short-retention CloudWatch group. Normalized evidence drops raw addresses and headers. Samples expire after 30 minutes and aggregates after two hours.

## Foundation checkpoint limits

- No AWS permission or service availability blocker remained for the deployed foundation. Local CDK synthesis used host access for Node.js package extraction. Live SDK smoke checks used the existing login profile with host network access.
- Flood, scrape, and mixed were evaluated offline. The final audit kept live apply disabled and used capped health and catalog reads.
- The app and storefront handoff is deployed. Browser verification covered the catalog and API-online status. Login, cart, checkout, and cache were verified through the live API.

## Intelligence evaluation setup

- Ran all six simulator profiles offline with seed 7 and a five-minute synthetic normal baseline of 24 events per minute. Ground truth and scenario names stay outside the investigation and model prompt. Synthetic client observations are pseudonyms and carry no authenticated identity.
- Reused `.local/demo-live-telemetry.json` as a capture input. Its two minutes and 25 joined app observations correctly returned `insufficient_evidence` with zero model calls. The six-profile run measures reasoning over fixtures. The capture check verifies real telemetry compatibility and the warm-up gate.
- Local smoke checks covered duplicate windows, cooldown, an ambiguous demand spike with missing client coverage, mixed rule hypotheses, malformed output, action bounds, and the model's numeric evidence projection.
- The baseline uses a median over recent minutes. Sustained shifts can become part of that baseline. This run covers one seed, sparse synthetic business telemetry, and no WAF ground truth or mitigation impact. The watcher uses a minimum sample gate and assumes the configured ingestion lag is adequate.
- The existing stack and storefront stayed running. No live simulator traffic, WAF changes, app-config changes, deployments, or enforcement were needed for this batch.

### Scenario results

| Fixture | Observation requests | Watcher assessment | Final Analyst finding | Change draft |
|---|---:|---|---|---|
| Normal | 24 | Normal minute | No investigation or Bedrock calls | None |
| Flash | 72 | Genuine surge | Bedrock genuine surge | Observe only |
| Flood | 72 | Bot flood | Bedrock bot flood | Login rate limit, 30 requests/minute per source IP, 300-second TTL |
| Scrape | 72 | Scraping | Rules fallback after an inconsistent Bedrock finding | Observe only |
| Slow | 24 | Slow dependency | Rules fallback after an inconsistent Bedrock finding | Observe only |
| Mixed | 72 | Bot flood and scraping | Bedrock bot flood with competing catalog explanations | Login rate limit, 30 requests/minute per source IP, 300-second TTL |

The final transcript is `.local/intelligence-evidence-comparison.jsonl`. The slow and scrape findings failed the consistency check that requires a supported hypothesis for the primary type. The final model run produced a subset of the supported catalogue. Local checks independently verified the login rate limit, catalog rate limit, and cached-read drafts with valid findings and rejected out-of-scope or malformed choices. A prior live model iteration submitted a catalog rate-limit draft. Cached-read proposal generation was verified locally.

Bedrock ran `amazon.nova-micro-v1:0` in `ap-southeast-2` using the existing project login. Toolkit confirmed the Free plan was active. The final run made 10 Converse requests, two per anomalous window, and recorded 18,426 input and 2,630 output tokens. Prompt and response-format development plus the final run logged 60 model calls with 116,198 input and 15,926 output tokens. That usage excludes the accepted P1.0 smoke and the local credential dependency error, which occurred before inference. Actual billing was not measured.

## P1.8 model comparison

AWS Toolkit confirmed the Free plan was active and `GetFoundationModelAvailability` returned authorized with regional availability for Nova Lite in `ap-southeast-2`. Both direct regional model IDs completed the measured run. Each received the same seed-7 fixture evidence, fixed prompts, tool schemas, candidate catalogue, validation, and two-turn budget. Scenario names and truth stayed in the evaluator. There were no per-fixture retries or prompt changes in the comparison.

| Fixture | Nova Micro | Nova Lite |
|---|---|---|
| Flash | Correct genuine surge. Observe. | Unknown. Conservative observe, missed the genuine surge. |
| Flood | Correct bot flood. Scoped login rate draft. | Correct bot flood. Observe only, missed a scoped draft. |
| Scrape | Model finding failed consistency validation. Rules fallback reported scraping. Observe. | Incorrect slow dependency. Observe. |
| Slow | Model finding failed consistency validation. Rules fallback reported slow dependency. Observe. | Correct slow dependency. Observe only, missed a cache draft. |
| Mixed | Partial bot flood finding. Scoped login rate draft addressed one component. | Partial bot flood finding. Observe only. |

| Metric | Micro | Lite |
|---|---:|---:|
| Exact model findings, excluding fallback and partial | 2/5 | 2/5 |
| Validation failures | 2/5 | 0/5 |
| Relevant change drafts before sandbox | 2 | 0 |
| Median analyst elapsed time, two-turn wall clock | 3,234 ms | 2,594 ms |
| Model calls | 10 | 10 |
| Input / output tokens | 18,426 / 2,630 | 18,361 / 1,680 |

Micro remains the default because it recognized the flash control and produced relevant drafts in the flood and mixed fixtures. Both final drafts lacked enough sandbox evidence to proceed. Lite used fewer output tokens and was faster in this sequential sample. One run of five cases cannot establish stable ranking, latency distributions, or incident accuracy. The first Micro measurement includes client initialization. The raw report is `.local/p18-model-comparison.jsonl`. Use `--model lite` or `--model micro` to override the default.

## P1.8 sandbox results

| Check | Result |
|---|---|
| Replay of Micro flood draft | Predicted 12 of 72 suspicious-proxy requests limited. No legitimate-proxy requests in the fixture, so disruption was unknown and the candidate was withheld. |
| Replay of Micro mixed draft | Predicted 0 of 24 suspicious-proxy requests limited. The remaining 48 requests were unclassified. Legitimate-proxy coverage was insufficient. |
| Local WAF-shaped fixture with separate sources | Predicted 10 of 40 repeated failed logins limited and 0 of 10 legitimate-proxy logins disrupted. The local validator returned supported. |
| Same local fixture with a shared source | Predicted the same 10 suspicious requests limited and 10 of 10 legitimate-proxy logins disrupted. The validator rejected it. |
| Capped sample and protected scope | Capped timestamp history returned insufficient evidence. A checkout rate draft was rejected. |
| Slow fixture and isolated storefront cache | 24 sampled catalog reads showed dependency work, with observed p95 576 ms versus a 23 ms baseline. All 24 reads could conditionally avoid the slow live read path. The local service served a fresh cached response in 0.195 ms. The sandbox kept deployed eligibility insufficient because the probe was isolated. Missing and expired cache evidence were also checked. |

Run output for the model drafts is in `.local/p18-sandbox-replay.json`. These are local counterfactuals and a local cache measurement. No live cache change, Count-mode test, traffic generation, enforcement or deployment occurred. The existing stack remains in use. No new AWS resources were created.

Dashboard integration uses the additive [sandbox result contract](INCIDENT_CONTRACT.md). A later workflow must consume `sandbox_results` before policy or approval. Live rate replay needs uncapped samples and joined WAF telemetry with trustworthy source grouping. Cache validation on the deployed workload needs an authenticated read-only probe supplying fresh metadata for the same registered capability. Live log joins, cache probes, and mitigation outcomes remain unverified in this batch.

## P1.5–P1.8 refinement

### Causes and changes

- The paired comparison exposed different failure modes. Micro submitted inconsistent findings on scrape and slow. Lite submitted structurally valid findings but mistook the scrape for a slow dependency and did not propose a cached read after correctly recognizing the slow fixture. Both models saw a long feature list with zeros and missing values suppressed. The revised tool shows selected current/baseline measurements, explicit zeros, dependency sample counts, top-two concentration, and rapid-repeat volume.
- The Analyst previously declared a primary diagnosis, assessed the individual hypotheses independently, and chose action IDs. The engine now derives the primary diagnosis from model-assessed support and validates cited measurable prerequisites. A compact transport failure or unsupported claim still triggers the observe-only fallback. Finding submission counts are now logged alongside model calls and evidence reads.
- The Planner generates scoped drafts for sufficiently confident, supported findings with the required workload capability and Watcher signals. Rate drafts use the legitimate rolling-source peak plus 25% headroom, bounded by the existing catalogue and skipped when the observed scope never exceeds the derived limit. The sandbox still fails closed on sparse, synthetic, or affected unknown traffic. Collateral rejection now uses the legitimate cohort in the candidate's route as the denominator, with at least five scoped and ten total legitimate-proxy requests required.
- Existing fixtures had no successful login, cart, or checkout observations, and the old 30-request preset exceeded the observed rate in some relevant cohorts. A separate seed-81391 holdout adds coherent browsing, login retries and successes, carts and checkouts, and independently timed repeated request bursts. Ground truth and profile names remained outside the engine and both tools.

### Frozen Micro evaluation

Each cell lists the final finding and the sandbox disposition of change drafts. Observe stayed available for every incident. The Holdout assessment did not change the prompts after the run.

| Fixture | Original fixtures, seed 7 | Held-out shopping traffic, seed 81391 |
|---|---|---|
| Flash | Rules fallback identified genuine surge after the model asserted an unsupported dependency slowdown. Observe. | Correct Bedrock genuine surge. Observe. |
| Flood | Correct Bedrock bot flood. Login limit estimated 52/72 suspicious-proxy requests reduced, versus 12/72 with the previous limit. Legitimate coverage insufficient. | Correct Bedrock bot flood. Login limit estimated 26/46 suspicious-proxy requests reduced versus 0/46, and 0/11 scoped legitimate-proxy requests disrupted. Synthetic grouping prevented clearance. |
| Scrape | Correct Bedrock scraping. Catalog limit estimated 52/72 suspicious-proxy requests reduced, versus 12/72. Legitimate coverage insufficient. | Correct Bedrock scraping. Catalog limit estimated 24/44 suspicious-proxy requests reduced versus 0/44, and 0/16 scoped legitimate-proxy requests disrupted. Synthetic grouping prevented clearance. |
| Slow | Correct Bedrock slow dependency. A cached-read draft could conditionally avoid 24/24 sampled live dependency reads. Isolated probe only. | Correct Bedrock slow dependency. A cached-read draft could conditionally avoid 16/16 sampled live dependency reads. Isolated probe only. |
| Mixed | Partial Bedrock bot-flood finding, scraping tentative and confidence 0.60. Observe. | Model submitted four findings in one turn, violating the single-submission contract. Rules fallback identified mixed. Observe. |

Exact Bedrock findings improved from 2/5 in the prior comparison to 3/5 on the same fixture set. The new held-out result was 4/5. These counts exclude fallback and partial results. There were two fallbacks in the ten-case run, six relevant change drafts, and no supported live draft. A WAF-shaped local check predicted that separate sources would limit 26/46 suspicious-proxy requests with zero impact to 11 scoped legitimate-proxy requests. Replaying a 10-request limit with a shared source predicted disruption to all 11 scoped legitimate-proxy requests and rejected the draft.

The single Sydney Nova Micro run used 20 Converse requests, 25,730 input tokens, and 6,295 output tokens. Median two-turn wall time was 2,992 ms. Lite was not rerun. Micro remains the default. The model trace is `.local/refinement-micro.jsonl`. Post-run deterministic replay with the scoped collateral gate and the previous 30-request limit for comparison is in `.local/refinement-replay.json`. Rate counts are estimates, with no measured WAF effects. A single seed per suite and sparse real traffic limit the conclusions.

### Deployed cache eligibility

A scoped read of the owned Sydney DynamoDB snapshot found a nonempty catalog entry and an age of 2,127.4 seconds. Read-only Lambda configuration confirmed the packaged demo handler, the expected application table, and no cache-age override. The application default is 3,600 seconds, so snapshot freshness covered a 300-second draft at the time of inspection. P1.8 exercised the normal cached-read path in an isolated in-memory storefront. Live request relief remains unverified.

## P1.9–P1.11 implementation and verification

- The pinned Cedar engine ran locally. The static guard and Cedar permit only sandbox-supported, reversible catalogue actions on registered routes. The private journal saves immutable approval material and rollback state before a mutation. Approval expires after three minutes at most, and observation age, cache lifetime, current pause state, policy revision, registration and target version can narrow that window.
- The WAF adapter uses the owned regional ACL and verifies its association to the registered REST stage. It sends one 60-second source-IP rate rule scoped by HTTP method and URI, guarded by the current WAF lock token. Rollback deletes only the exact recorded rule and preserves unrelated rules and ACL settings. The cache adapter conditionally changes only its owned flag and tracking fields. Restore increments the config version and preserves fault delay and unrelated attributes.
- The verifier waits at least 60 seconds after apply before accepting a post-apply window. WAF recovery requires observed blocks attributed to the owned rule and fewer suspicious proxy requests reaching the app. Cached-read recovery requires successful fresh cache reads and catalog p95 improvement. Both require healthy controlled shopper probes and acceptable app errors. Absent benefit or evidence triggers rollback within four minutes or by TTL, whichever comes first. A live-bound rollback includes a second reconciliation after a propagation interval.
- Local smoke checks exercised WAF request-shape validation against the installed botocore model, measured WAF and cache recovery, duplicate apply, TTL cleanup while paused, and conditional restores preserving unrelated WAF rules and the storefront fault delay. Thirteen blocked cases made zero writes. Fault checks covered interrupted apply with a new worker, a timeout after a mock WAF write, shopper regression, verification timeout, and config drift that correctly escalated to `NEEDS_REVIEW`. The mocked CloudWatch reader counted blocks for only the selected rule and measured successful fresh cached reads. The untracked run harness is `.local/p19-p111-smoke.py`.
- Nova Micro stays the default. The submission prompt now asks for all hypotheses in one tool call. The Analyst accepts the first submission in the valid evidence-then-finding sequence and ignores subsequent calls. It still validates the first finding normally and logs all attempts. A mocked four-submission turn retained only the first under the two-call budget. Live mixed-incident quality was not rerun. No new Bedrock calls or AWS writes were made.

### Responder handoff before the operator backend deployment

- Antigravity's [standalone dashboard](../dashboard/README.md) renders the [additive incident schema](INCIDENT_CONTRACT.md), including policy, approval, before/after verification, rollback, audit events, and the incident report. The six replay cases use mock targets. The Operator API client has local contract coverage. Authenticated callbacks, operator identity, dashboard CORS, and controlled shopper probes remain integration work.
- The deployed responder can reuse the current regional ACL, REST stage, app config table, and two log groups. Keep the ACL dedicated to the registered workload stage. The private responder needs `wafv2:GetWebACL`, `wafv2:GetWebACLForResource`, and `wafv2:UpdateWebACL` scoped to the owned regional ACL as supported for API Gateway. The cache adapter needs `dynamodb:GetItem` and `dynamodb:UpdateItem` on the existing config table limited by `dynamodb:LeadingKeys` to the registered workload. The stack binding resolver needs `cloudformation:DescribeStacks` on the owned stack, or the deployment can supply validated bindings directly. The verifier's read role needs `logs:FilterLogEvents` on the two owned groups. The Analyst needs no responder permissions. Validate the final role policy with IAM Access Analyzer at deployment.
- Package the Cedar wheel for the deployed Python runtime and architecture. The current response journal is SQLite and must be owned by one durable worker. An AWS deployment needs a durable journal, conditional workload reservation, authenticated decision handling, and reliable verification and expiry scheduling before enabling live execution. The WAF rule and DynamoDB flag have no native expiry. A deployed workload also needs a fresh read-only, workload-bound cache probe and same-window controlled shopper results. Confirm actual edge blocks, evidence lag, and restoration during authorized integration verification.
- No roles or AWS resources were created or changed in these batches. The live responder is disabled by default and is not wired to the deployed stack.
