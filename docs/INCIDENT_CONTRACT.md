# Frostwatch incident and mitigation contract

Version 1 is shared by the investigation CLI, response worker, and operator API. The CLI emits one JSON object per observation minute. The response worker augments that incident after the backend selects a candidate.

## Operator HTTP contract

Use the `OperatorApiUrl` stack output as the base URL. Send the Cognito **access token** in `Authorization: Bearer <token>` on every request except CORS preflight. The pool requires admin-created users. Use the `OperatorLoginUrl` authorization-code flow with PKCE and redeem the code at `OperatorTokenUrl` using `OperatorClientId`, the registered callback URL and the original verifier. Keep tokens in memory. `readers` and `operators` can read. Only `operators` can decide or pause. API Gateway verifies the JWT and the service verifies the app client, token use, group and subject. `VITE_OPERATOR_API_BASE_URL` and `VITE_WORKLOAD_ID=frosty-finds` configure the dashboard. `OperatorOrigin` and `OperatorCallbackUrl` configure the exact browser origin and OAuth redirect. Local defaults are `http://localhost:5174` and `http://localhost:5174/`.

| Method and path | Request | Success |
|---|---|---|
| `GET /health` | None | `{ok, paused, live_apply_enabled}` |
| `GET /workloads/{id}/metrics` | None | `{telemetry, workload, paused}`. `telemetry` is the latest persisted capture (`null` until collected). Includes `window`, `summary`, and `minutes`. |
| `GET /incidents` | None | `{incidents, totals}`. Up to 20 most recent records. `totals` contains `total_incidents` (all retained, unexpired records), `incident_counted_at`, `bedrock_calls_today` (reserved inference attempts, including fallback and historical two-call reservations), and `bedrock_date_utc`. The count refreshes within 30 seconds, or when the newest incident changes. |
| `GET /incidents/{id}` | None | `{incident}` with the lifecycle fields below. |
| `POST /incidents/{id}/approve` | `{proposal_digest}` with the lowercase 64-character SHA-256 digest | `{incident}` with the recorded decision. Execution proceeds asynchronously only when explicitly enabled. |
| `POST /incidents/{id}/reject` | Same digest body | `{incident}` with the recorded rejection. |
| `POST /workloads/{id}/pause` | `{paused: boolean}` | `{paused}`. Pause blocks new applies and allows cleanup. |

Errors use `{error, message}`. Status codes include `400` for malformed input, `401` for missing or invalid token, `403` for insufficient privileges, `404` for unknown IDs, `409` for stale or conflicting state (including disabled live apply), `429` for throttling, and `503` for unavailable storage. Reload on conflict. A repeated identical decision returns the stored state. Approval is bound to the selected digest and authenticated subject. An accepted approval can still end in `REJECTED` or `EXPIRED` on the worker's final checks. `RESOLVED` describes measured benefit while a TTL-bound change is active. `ROLLED_BACK` verifies restoration and the rollback reason distinguishes normal expiry from failure. `NEEDS_REVIEW` holds the workload lock for manual reconciliation. Poll at 30 seconds or slower. An API read never triggers a probe or model invocation.

## Watcher result

| Field | Contract |
|---|---|
| `decision` | `NORMAL`, `NEW_ANOMALY`, `EXISTING_INCIDENT_UPDATED`, `INVESTIGATION_PENDING`, `INVESTIGATION_CAPACITY`, `insufficient_evidence`, `duplicate`, or `stale`. New anomalies reserve investigation; repeated observations update the incident separately. Older saved evaluations may use the previous decision names. |
| `incident` | Present for `anomaly`, and for a duplicate when a stored incident exists for the same workload and observation minute. |

The baseline is the median across the registered number of healthy minutes (five by default). A cold start requires at least ten app events per baseline minute with the default settings. Anomalous minutes do not enter the baseline. Consecutive clean observations permit gradual adaptation, resuming after two clean minutes by default. Truncated or malformed evidence and missed windows interrupt streaks. After a collection gap longer than the aggregate retention interval, warm-up starts again. SQLite and the scheduled Watcher's conditional DynamoDB state update share this logic. The scheduled Watcher reserves each attempted inference against a maximum of 12 model calls per UTC day. Historical two-call reservations remain charged on the transition day. Incident deduplication compares mechanism, observation continuity, and aggregate behavioral characteristics per workload. A new mechanism or a material shift in two comparable behavioral measurements is independently eligible. A complete normal observation closes episode continuity immediately; the configured recovery interval (two minutes by default) still governs baseline adaptation and bounds continuity across missing observations. An immediate restart without an observable healthy interval can remain indistinguishable from continuous traffic. `latest_observation` keeps the most recent window, signals, hypotheses, aggregate evidence and settlement status separate from the original investigation and approval material. Pending investigations retain the 60-second settlement gate; only new settled investigations invoke inference.

## Incident

| Field | Contract |
|---|---|
| `schema_version` | Integer, currently `1`. |
| `incident_id`, `workload_id` | Stable UUID for a workload and observation window end, and registered workload identifier. |
| `opened_at` | UTC creation timestamp. Replay observation timestamps still come from the input. |
| `observation_window`, `baseline_window` | Objects with ISO 8601 UTC `start` and exclusive `end`. The baseline window encloses the actual healthy observations, which can be nonconsecutive. |
| `baseline_minutes`, `anomaly_streak`, `signal_streaks` | Optional list of actual healthy minute windows, count of consecutive anomalous observation minutes, and consecutive counts per active Watcher signal. Earlier incidents can omit these fields. |
| `state` | The current investigation producer emits `PLANNED` when a sandbox-supported change is selected and `OBSERVED` otherwise, including when all drafts were withheld. Earlier saved incidents may use `PLANNED` for generated drafts. A response record can additionally use the lifecycle states below. |
| `primary_type` | `bot_flood`, `scraping`, `slow_database`, `genuine_surge`, `mixed`, or `unknown`. |
| `confidence`, `severity`, `summary` | Confidence in [0,1], uncalibrated. Severity is `low`, `medium`, or `high`. Render the summary as plain text. |
| `hypotheses` | Array of objects with `type`, `assessment` (`supported`, `possible`, or `contradicted`), `reason`, and `evidence_refs` (supporting references for adaptive findings). Adaptive hypotheses additionally include `conflicting_evidence_refs`, structured `measurements`, and observed `limitations` codes. Mixed Bedrock findings require two supported hypotheses. The rules fallback may offer zero or more tentative hypotheses. |
| `evidence_refs`, `evidence` | References resolve within the incident by block `id` (`traffic`, `login`, `catalog`). Each block has `metrics.current` and `metrics.baseline`. Metric values are counts, fractions from 0 to 1, latency in ms, intervals in seconds, or null when unavailable. Current WAF counts are independent of app counts. |
| `coverage` | Evidence-provider coverage metadata. Fixture WAF is unavailable. Optional `replay` reports `complete`, `reason`, `rate_complete`, `rate_reason`, and `retained_events` (with a bounded `limit` for fresh collection). Complete describes the observed capture; late events remain possible. Display missing, truncated and late telemetry alongside evidence. |
| `watcher_signals`, `initial_hypotheses` | Deterministic threshold reasons and tentative classifications, generated independently of Bedrock. |
| `analysis_source`, `analysis_error`, `model_usage` | `bedrock` for validated model output or `rules` for the local fallback. Error is nullable. Usage includes reserved model attempts and, when available, `strategy`, `transport_calls`, tool attempts and permitted calls, evidence reads and characters, finding submissions, elapsed time, and input/output tokens. Reservations can be charged before transport. |
| `evidence_sufficiency`, `abstain`, `hypothesis_validation` | Optional adaptive diagnostic sufficiency (`sufficient`, `partial`, or `insufficient`), explicit abstention, and per-hypothesis validation rejection codes. These describe diagnosis and are independent of model confidence and mitigation eligibility. Rules-only assessments are insufficient for changes. |
| `investigation_evidence`, `investigation_queries` | Optional exact allowlisted evidence delivered to the adaptive Analyst, merged by block ID, and the distinct retrieval names used. Entries contain `metrics.current`, `metrics.baseline`, and limitation codes. Traffic history can include numeric `recent_minutes` and `healthy_minutes` with UTC starts. `waf` contains WAF metric comparisons and capture-level coverage counts prefixed with `capture_`; capture counts have no baseline value. |
| `proposed_actions` | Array with an observe option first, followed by up to three distinct rate alternatives per eligible scope and at most one eligible cache candidate. All alternatives use the same evidence. |
| `sandbox_results` | Optional array of validation results keyed by `action_id`. Earlier stored incidents can omit it. |
| `selected_action`, `selection_rationale` | Optional selected supported action ID (null when observing) and the deterministic comparison explanation. Selection makes no approval or execution decision. |

The adaptive Strands Analyst starts with a compact numeric summary, Watcher signals, and competing hypotheses. It can call `traffic_history`, `route_behavior(route)` for login or catalog, `dependency_health`, and `waf_observations` against the already collected workload evidence and known healthy baseline. `submit_finding` ends the investigation and must be called alone. The tools accept no paths, raw logs, arbitrary time ranges, queries or mutations. The fixed two-turn Analyst remains available for evaluation.

The adaptive submission contains `hypotheses`, `confidence`, `uncertainty` and `abstain`. Each hypothesis supplies `type`, `assessment`, `reason` and applicable `support` or `conflict` ID lists. The numeric evidence blocks expose a `comparisons` map. Python resolves only published comparisons, copies measured pairs and observed limitations into the incident and maps IDs back to the existing block references. Traffic history and WAF coverage provide context. The adaptive model no longer submits numeric values, minute selectors or limitation codes. Previously stored historical measurements retain their original meaning.

| ID | Block | Required support |
|---|---|---|
| L1 | login | Login failures increased. |
| C1 | catalog | Requests increased and at least one comparable top-client share or rapid-repeat count increased. Low client coverage disqualifies support. |
| D1 | catalog | Dependency p95 increased by more than 100 ms with at least five samples on each side. |
| T1 | traffic | Requests increased and client breadth at least doubled, with at least 80% coverage on both sides and current top-client share at most 25%. |

Incomplete application collection prevents support. Contradiction requires a contrary measured comparison for the same mechanism. A tentative demand explanation may cite verified login or catalog abuse indicators as competing evidence. Duplicate hypotheses invalidate the submission. Independently invalid evidence claims are withheld. If none survive, malformed or unsupported submissions fall back to rules. Explicit abstention produces an unknown, observe-only diagnosis. Only supported mechanisms determine the primary classification. Display severity is low without support, medium for one mechanism and high for mixed. The summary includes qualitative uncertainty. Neither free text nor severity grants mitigation eligibility.

The ordinary `evidence` array retains the Watcher aggregates for the dashboard, with a WAF comparison block added if retrieved. The adaptive projection in `investigation_evidence` is the authoritative record of what the model was shown. The planner, sandbox, policy and worker retain their existing responsibilities and mandatory model participation for eligible changes.

## Proposal

| Field | Contract |
|---|---|
| `action_id` | Stable incident UUID plus catalogue entry ID, with the rate limit appended for distinct rate alternatives. Treat the ID as opaque. |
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
| `coverage` | Observed and persisted-sample request counts, with optional `replay_complete`. Rate replay also reports the grouping source and counts from the complete in-memory replay in scope across the observation and warm-up window. The latter counts can exceed the persisted sample count. |
| `estimate` | Nullable. Rate estimates contain `legitimate_proxy_n`, `legitimate_proxy_disrupted`, `legitimate_proxy_disruption_fraction`, `suspicious_proxy_n`, `suspicious_proxy_reduced`, `suspicious_proxy_reduction_fraction`, `unknown_n`, `unknown_affected`, and `would_limit_total`. Fractions range from 0 to 1 and are null without a denominator. Cache estimates include the sample count, potential live dependency reads avoided in that sample, and the observed and baseline dependency p95 in milliseconds. |
| `cache_observation` | Nullable read-only probe metadata with `source`, `checked_at`, snapshot age, maximum age, whether the probe served from cache, measured probe latency in ms, and whether the snapshot remains fresh through the candidate TTL. An isolated storefront observation describes local execution only. |

Rate replay approximates one-minute WAF limits. Its legitimate proxy uses successful login, cart, and checkout signals. Its suspicious proxy uses repeated failed logins or repeated catalog reads. Unclassified traffic stays unknown. Render estimated counts separately from any eventual WAF enforcement results. AWS replay derives an ephemeral grouping key from the WAF-observed address and uses the WAF timestamp. The shared scope uses exact POST login paths and GET catalog paths (including descendants), with both registered stage forms. The transient history is separate from stored samples. Unjoined or inconsistent records, incomplete history, affected unknown traffic, and sparse legitimate proxies can lead to insufficient evidence. Synthetic client grouping is useful for local comparison and cannot clear a source-IP draft.

Rate estimates may also include `scoped_legitimate_proxy_n` and `scoped_legitimate_proxy_disruption_fraction`. The latter is null when there are no legitimate proxies in the candidate's route group. The safety screen uses the scoped denominator so unaffected shoppers elsewhere do not dilute estimated disruption.

Cache impact counts potentially avoided live reads in the complete collected observation. The scheduled Watcher invokes the registered IAM-only, read-only cache probe for deployed cache candidates. The probe exercises the actual cached-read code with a durable snapshot and an ephemeral config. The CLI's isolated cache evidence cannot clear deployed Cedar policy. When both cache relief and rate restriction pass validation, the selection prefers cache relief before restricting traffic. Rate alternatives are ranked by lower unknown and legitimate disruption, higher suspicious traffic reduction and evidence coverage, with stable tie-breakers.

## Policy and response lifecycle

The following optional fields match the dashboard's existing extension points. `rollback` and `incident_report` are additional fields the dashboard can consume when available. The Watcher envelope, existing incident fields, `sandbox_results`, and `schema_version: 1` remain compatible with earlier records. A plain investigation record may include `selected_action`; policy, approval, execution and restoration fields appear when the response worker prepares or advances a change.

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
python -m scripts.check_analyst
python -m scripts.investigate evaluate
python -m scripts.investigate capture
python -m scripts.investigate evaluate-refinement --probe-local-cache
```

The optional `live --watch` CLI mode uses existing CloudWatch evidence and a two-minute ingestion lag by default. Bedrock is opt-in with `--bedrock`. Use a separate `--db` for historical captures and for live watching. The deployed EventBridge schedule uses its own bounded Watcher and DynamoDB journal.

`--model micro` and `--model lite` select the in-Region model and imply Bedrock. `--bedrock` defaults to the adaptive Analyst using Micro; `--strategy fixed --bedrock` runs the prior two-turn baseline. `compare-models` retains the fixed comparison by default, with `--strategy adaptive` available. These options invoke Bedrock.

The original comparison used this command. These two fixtures now serve as development regression cases. Running it again requires a new model-call allowance.

```powershell
python -m scripts.investigate compare-strategies --bedrock --model micro --fixture-suite held_out --scenario flood --scenario mixed
```

This pair of cases permits at most 12 model attempts (four fixed and eight adaptive), 16,400 generated output tokens, and an estimated input ceiling of 8,000 tokens per model call when the SDK estimate is available. It uses local telemetry fixtures and invokes the real selected model only when explicitly run. See the [evaluation report](ADAPTIVE_ANALYST_EVALUATION.md) for the original comparison and the subsequent adaptive-only run.

