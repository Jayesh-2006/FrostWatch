# Frostwatch incident and mitigation contract

Version 1 is shared by the investigation CLI, response worker, and operator API. The CLI emits one JSON object per observation minute. The response worker augments that incident after the backend selects a candidate.

## Operator HTTP contract

Use the `OperatorApiUrl` stack output as the base URL. Send the Cognito **access token** in `Authorization: Bearer <token>` on every request except CORS preflight. The pool requires admin-created users. Use the `OperatorLoginUrl` authorization-code flow with PKCE and redeem the code at `OperatorTokenUrl` using `OperatorClientId`, the registered callback URL and the original verifier. Keep tokens in memory. `readers` and `operators` can read. Only `operators` can decide or pause. API Gateway verifies the JWT and the service verifies the app client, token use, group and subject. `VITE_OPERATOR_API_BASE_URL` and `VITE_WORKLOAD_ID=frosty-finds` configure the dashboard. `OperatorOrigin` and `OperatorCallbackUrl` configure the exact browser origin and OAuth redirect. Local defaults are `http://localhost:5174` and `http://localhost:5174/`.

| Method and path | Request | Success |
|---|---|---|
| `GET /health` | None | `{ok, paused, live_apply_enabled}` |
| `GET /workloads/{id}/metrics` | None | `{telemetry, workload, paused}`. `telemetry` is the latest persisted capture (`null` until collected). Includes `window`, `summary`, and `minutes`. |
| `GET /incidents` | None | `{incidents}`. Up to 20 most recent records. |
| `GET /incidents/{id}` | None | `{incident}` with the lifecycle fields below. |
| `POST /incidents/{id}/approve` | `{proposal_digest}` with the lowercase 64-character SHA-256 digest | `{incident}` with the recorded decision. Execution proceeds asynchronously only when explicitly enabled. |
| `POST /incidents/{id}/reject` | Same digest body | `{incident}` with the recorded rejection. |
| `POST /workloads/{id}/pause` | `{paused: boolean}` | `{paused}`. Pause blocks new applies and allows cleanup. |

Errors use `{error, message}`. Status codes include `400` for malformed input, `401` for missing or invalid token, `403` for insufficient privileges, `404` for unknown IDs, `409` for stale or conflicting state (including disabled live apply), `429` for throttling, and `503` for unavailable storage. Reload on conflict. A repeated identical decision returns the stored state. Approval is bound to the selected digest and authenticated subject. An accepted approval can still end in `REJECTED` or `EXPIRED` on the worker's final checks. `RESOLVED` describes measured benefit while a TTL-bound change is active. `ROLLED_BACK` verifies restoration and the rollback reason distinguishes normal expiry from failure. `NEEDS_REVIEW` holds the workload lock for manual reconciliation. Poll at 30 seconds or slower. An API read never triggers a probe or model invocation.

## Watcher result

| Field | Contract |
|---|---|
| `decision` | `normal`, `insufficient_evidence`, `anomaly`, `duplicate`, or `cooldown`. An anomaly starts investigation. Normal and insufficient evidence skip inference. |
| `incident` | Present for `anomaly` and `duplicate`. A duplicate returns the stored incident for the same workload and observation minute. |

The baseline is the preceding five complete UTC minutes, using the median of each metric. The Watcher requires at least ten app events per baseline minute and rejects explicitly truncated sources. The local runner uses SQLite for deduplication and cooldown. The deployed Watcher conditionally claims a DynamoDB window before inference, enforces the five-minute workload cooldown, and reserves at most six investigated anomalies per UTC day for Nova Micro.

## Incident

| Field | Contract |
|---|---|
| `schema_version` | Integer, currently `1`. |
| `incident_id`, `workload_id` | Stable UUID for a workload and observation window end, and registered workload identifier. |
| `opened_at` | UTC creation timestamp. Replay observation timestamps still come from the input. |
| `observation_window`, `baseline_window` | Objects with ISO 8601 UTC `start` and exclusive `end`. |
| `state` | The investigation producer emits `PLANNED` for change drafts and `OBSERVED` otherwise. A response record can additionally use the lifecycle states below. |
| `primary_type` | `bot_flood`, `scraping`, `slow_database`, `genuine_surge`, `mixed`, or `unknown`. |
| `confidence`, `severity`, `summary` | Confidence in [0,1], uncalibrated. Severity is `low`, `medium`, or `high`. Render the summary as plain text. |
| `hypotheses` | Array of objects with `type`, `assessment` (`supported`, `possible`, or `contradicted`), `reason`, and `evidence_refs`. Mixed Bedrock findings require two supported hypotheses. The rules fallback may offer zero or more tentative hypotheses. |
| `evidence_refs`, `evidence` | References resolve within the incident by block `id` (`traffic`, `login`, `catalog`). Each block has `metrics.current` and `metrics.baseline`. Metric values are counts, fractions from 0 to 1, latency in ms, intervals in seconds, or null when unavailable. Current WAF counts are independent of app counts. |
| `coverage` | Evidence-provider coverage metadata. Fixture WAF is unavailable. Display missing, truncated and late telemetry alongside evidence. |
| `watcher_signals`, `initial_hypotheses` | Deterministic threshold reasons and tentative classifications, generated independently of Bedrock. |
| `analysis_source`, `analysis_error`, `model_usage` | `bedrock` for validated model output or `rules` for the local fallback. Error is nullable. Usage includes attempted model calls and, when available, the model ID, tool reads, and input/output tokens. |
| `proposed_actions` | Array with an observe option first, followed by up to three typed change candidates. |
| `sandbox_results` | Optional array of validation results keyed by `action_id`. Earlier stored incidents can omit it. |

The Bedrock agent sees an allowlisted numeric evidence projection through a fixed read-only Strands tool. It has no live-telemetry or write tools. The model assesses competing hypotheses. The engine validates cited evidence, checks basic factual prerequisites for supported hypotheses, and derives `primary_type` from their support. The planner builds drafts from supported findings, workload capabilities, and observed traffic. Fallback findings remain observe-only. Free-text reasons and expected outcomes are hypotheses for display.

## Proposal

| Field | Contract |
|---|---|
| `action_id` | Stable incident UUID plus catalogue entry ID. |
| `type` | `observe`, `waf_rate_limit`, or `enable_cached_reads`. |
| `target_ref` | Logical workload identifier. A later backend resolves the registered AWS binding. |
| `route_group` | `login` or `catalog` for changes, null for observe. |
| `parameters` | Observe uses `{}`. Rate drafts use an integer `requests_per_minute` and `aggregation: "source_ip"`. The planner adds headroom to the measured legitimate rolling peak and proposes a rate only when scoped activity exceeds it. The sandbox checks the draft against collateral and coverage gates. Cached reads use the registered `capability` string. |
| `ttl_seconds`, `reversible` | Change TTL 60–900 seconds, observe TTL 0. `reversible` describes catalogue intent. |
| `requires_approval` | True for change candidates, false for observe. |
| `rationale`, `expected_signal`, `evidence_refs` | Plain text and references to incident evidence blocks. |

Display candidates as drafts. Present sandbox predictions independently of policy and execution evidence.

## Sandbox result

| Field | Contract |
|---|---|
| `action_id` | Matches a proposed action within the incident. |
| `kind`, `method` | `kind` is `prediction`. Method is `rolling_rate_replay`, `cache_eligibility`, or `none` for observe. |
| `status`, `reason` | `supported`, `rejected`, `insufficient_evidence`, or `observe`, with a stable machine-readable reason. `supported` means the candidate passed this replay screen. It grants no approval or authority to apply. |
| `window` | Same observation window for every candidate. Rate replay also reads the preceding 60 seconds to initialize the counters. |
| `coverage` | Observed and sampled request counts. Rate replay also reports the grouping source and keyed-sample counts in scope across the replay and warm-up window. |
| `estimate` | Nullable. Rate estimates contain `legitimate_proxy_n`, `legitimate_proxy_disrupted`, `legitimate_proxy_disruption_fraction`, `suspicious_proxy_n`, `suspicious_proxy_reduced`, `suspicious_proxy_reduction_fraction`, `unknown_n`, `unknown_affected`, and `would_limit_total`. Fractions range from 0 to 1 and are null without a denominator. Cache estimates include the sample count, potential live dependency reads avoided in that sample, and the observed and baseline dependency p95 in milliseconds. |
| `cache_observation` | Nullable read-only probe metadata with `source`, `checked_at`, snapshot age, maximum age, whether the probe served from cache, measured probe latency in ms, and whether the snapshot remains fresh through the candidate TTL. An isolated storefront observation describes local execution only. |

Rate replay approximates one-minute WAF limits. Its legitimate proxy uses successful login, cart, and checkout signals. Its suspicious proxy uses repeated failed logins or repeated catalog reads. Unclassified traffic stays unknown. Render estimated counts separately from any eventual WAF enforcement results. AWS replay derives an ephemeral grouping key from the WAF-observed address and uses the WAF timestamp. Unjoined records, capped samples, affected unknown traffic, and sparse legitimate proxies can lead to insufficient evidence. Synthetic client grouping is useful for local comparison and cannot clear a source-IP draft.

Rate estimates may also include `scoped_legitimate_proxy_n` and `scoped_legitimate_proxy_disruption_fraction`. The latter is null when there are no legitimate proxies in the candidate's route group. The safety screen uses the scoped denominator so unaffected shoppers elsewhere do not dilute estimated disruption.

Cache impact counts potentially avoided live reads in the sample. The scheduled Watcher invokes the registered IAM-only, read-only cache probe for deployed cache candidates. The probe exercises the actual cached-read code with a durable snapshot and an ephemeral config. The CLI's isolated cache evidence cannot clear deployed Cedar policy.

## Policy and response lifecycle

The following optional fields match the dashboard's existing extension points. `rollback` and `incident_report` are additional fields the dashboard can consume when available. The Watcher envelope, existing incident fields, `sandbox_results`, and `schema_version: 1` retain their existing meanings. A plain investigation record omits the response fields.

| Field | Contract |
|---|---|
| `selected_action` | Selected proposal's `action_id`. This worker handles one selected action per incident and one active mutation per workload. |
| `policy` | `decision` is `RequestApproval` or `Forbid`. `allowed` means eligible for approval. `reasons` contains machine-readable denial codes. `cedar_policy_version` is the policy hash when Cedar evaluation applies. Eligible records carry `proposal_digest` and an ISO UTC `expires_at`. |
| `approval` | `status` is `pending`, `approved`, `rejected`, or `expired`. Includes `proposal_digest` and `expires_at`. Recorded decisions add `decided_by` and `decided_at` from the authenticated operator boundary. |
| `execution` | `status` is `applying`, `submitted`, `confirmed`, `denied`, `apply_uncertain`, or `restored`. `submitted` means the target acknowledged the write. `applied_actions` entries contain `action_id`, logical `target_ref`, `applied_at`, the mitigation `expires_at`, and opaque `snapshot_id`. `rollback_snapshot_available` signals private storage of prior state. |
| `verification` | `status` is `waiting`, `recovered`, `regression`, or `failed`. May include `summary`, `verified_at`, `rollback_triggered`, and `rollback_verified`. `before_after` contains `before` and a nullable `after` measurement. A recovery stays recorded if the mitigation subsequently expires and rolls back. |
| `rollback` | `status` is `pending`, `restored`, or `failed`. Includes the trigger `reason` and `started_at`. May include `confirm_after`, `verified_at`, or an error class. Restoration checks the owned configuration. Verification of traffic recovery is recorded independently. |
| `audit_events` | Ordered records containing UTC `timestamp`, `state`, `actor`, and plain-text `message`. |
| `incident_report` | Deterministic summary of current `state`, `summary`, `action_id`, and the latest `verification` and `rollback`. |

Policy uses the static action catalogue, route guard, supported sandbox result, recent evidence, and Cedar. The approval digest binds canonical proposal and sandbox data, the private target binding and version, workload registration, pre-apply measurements, policy revision, and expiry. The worker rechecks approval, policy, pause, expiry, and target version before applying. AWS evidence must originate from the registered WAF and REST stage in the trusted collector. Imported captures and synthetic client grouping cannot authorize a live change.

`PENDING_APPROVAL` remains the state between a recorded approval and the apply call. Use `approval.status` to distinguish those steps. Apply records `APPLYING` before the write and `VERIFYING` once acknowledged. A healthy measured recovery emits `RESOLVED` while TTL cleanup remains scheduled. Rejection or expiry before apply has no mutation. Failed or interrupted execution, regressions, insufficient evidence by the deadline, and TTL expiry enter `ROLLING_BACK`. Successful restoration emits `ROLLED_BACK`. Ownership conflicts or unconfirmed restoration emit `NEEDS_REVIEW` and retain the workload reservation and snapshot for investigation.

Measurement windows are complete UTC minutes with `start`, `end`, `collected_at`, `source` (`isolated` or `owned_cloudwatch`), opaque `target_binding`, and `complete`. `scope` binds the route and `owned_rule` names the exact WAF rule being measured, when applicable. Counts include scoped requests, app requests and 5xx, suspicious app proxy requests (nullable), owned-rule WAF blocks, successful fresh cached reads, and controlled shopper probe attempts and successes. `scoped_p95_ms` is nullable. Keep all fixture/mocked displays labeled with their fixture provenance. A result marked `owned_cloudwatch` is reserved for actual measurements when deployed.

### Backend handoff

- The trusted backend selects an action from its stored incident and calls `Response.prepare` with the observed pre-change minute. Use the resulting projection or `Response.get` for incident reads. Keep private journal records and snapshots server-side.
- The authenticated operator boundary calls `Response.decide` with the stored incident ID, submitted digest, and Cognito subject. The journal persists the decision before the responder releases its Step Functions task token. Task tokens stay in private journal records.
- The worker calls `apply` after an approved callback and uses `Response.measurement_inputs` to bind the collector and canary counts to the same post-apply minute. The cleanup schedule reconciles active mutations and expirations, including measured successes whose TTL elapses. Pause keeps cleanup eligible. DynamoDB revisions and the active-workload pointer protect against duplicate state transitions. Only the responder has workload mutation permissions.
- Continue rendering absent response fields as unavailable. Render sandbox estimates, execution acknowledgment, measured recovery, and confirmed restoration as distinct signals.

## Run locally

```powershell
python -m scripts.investigate evaluate
python -m scripts.investigate capture
python -m scripts.investigate evaluate --bedrock
python -m scripts.investigate evaluate --model lite --probe-local-cache
python -m scripts.investigate evaluate-refinement --model micro --probe-local-cache
```

The optional `live --watch` CLI mode uses existing CloudWatch evidence and a two-minute ingestion lag by default. Bedrock is opt-in with `--bedrock`. Use a separate `--db` for historical captures and for live watching. The deployed EventBridge schedule uses its own bounded Watcher and DynamoDB journal.

`--model micro` and `--model lite` select the in-Region model and imply Bedrock. `--bedrock` uses the measured default, Micro. `compare-models` explicitly runs the two-model, five-fixture comparison.

