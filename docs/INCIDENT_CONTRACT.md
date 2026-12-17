# Frostwatch incident and mitigation contract

Version 1 covers P1.5–P1.8. The CLI emits one JSON object per observation minute. It is the local producer for the Antigravity dashboard handoff. The command does not serve an HTTP API.

## Watcher result

| Field | Contract |
|---|---|
| `decision` | `normal`, `insufficient_evidence`, `anomaly`, `duplicate`, or `cooldown`. An anomaly starts investigation. Normal and insufficient evidence skip inference. |
| `incident` | Present for `anomaly` and `duplicate`. A duplicate returns the stored incident for the same workload and observation minute. |

The baseline is the preceding five complete UTC minutes, using the median of each metric. The Watcher requires at least ten app events per baseline minute and rejects explicitly truncated sources. A SQLite database enforces exact-window deduplication and a five-minute workload cooldown for the local scheduled runner.

## Incident

| Field | Contract |
|---|---|
| `schema_version` | Integer, currently `1`. |
| `incident_id`, `workload_id` | Stable UUID for a workload and observation window end, and registered workload identifier. |
| `opened_at` | UTC creation timestamp. Replay observation timestamps still come from the input. |
| `observation_window`, `baseline_window` | Objects with ISO 8601 UTC `start` and exclusive `end`. |
| `state` | `PLANNED` when there is a change candidate, otherwise `OBSERVED`. |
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

Display candidates as drafts. A sandbox result adds evidence to the candidate. Policy decisions, approval controls, apply status, and rollback evidence arrive in later batches.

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

Cache impact counts potentially avoided live reads in the sample. It does not forecast end-to-end latency. The live CLI does not supply a cache probe. A production integration must inject recent read-only probe metadata bound to the registered workload and fallback capability. Local probe data is insufficient for a deployed cache candidate.

## Run locally

```powershell
python -m scripts.investigate evaluate
python -m scripts.investigate capture
python -m scripts.investigate evaluate --bedrock
python -m scripts.investigate evaluate --model lite --probe-local-cache
python -m scripts.investigate evaluate-refinement --model micro --probe-local-cache
```

The optional `live --watch` mode schedules the same check once per complete minute against existing CloudWatch evidence, with a two-minute ingestion lag by default. It uses the existing owned-stack bindings. Bedrock is opt-in with `--bedrock`. Use a separate `--db` for historical captures and for live watching. The deployed AWS stack does not schedule this runner.

`--model micro` and `--model lite` select the in-Region model and imply Bedrock. `--bedrock` uses the measured default, Micro. `compare-models` explicitly runs the two-model, five-fixture comparison.

