# Frostwatch implementation status

Last verified 17 Dec 2026. The foundation stack and Frosty Finds demo remain deployed in Sydney.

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
