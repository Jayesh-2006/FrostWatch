# Frostwatch Telemetry API Contract & Backend Requirements

Concise, additive contract for near-real-time monitoring on the existing Operator REST API. Reuse existing endpoints and authentication (`Authorization: Bearer <cognito_access_token>`). Zero new AWS services and zero breaking changes to existing response fields.

## Target Configuration

| Setting | Target | Current Deployed |
|---|---:|---:|
| Dashboard polling interval | 3 seconds | 30 seconds (minimum enforced in UI) |
| Watcher execution interval | 15 seconds | 60 seconds (`rate(1 minute)`) |
| Observation window | Rolling 60 seconds | Whole-minute, lagged 1–2 full minutes |
| Healthy baseline | 5 minutes (excluding incident/anomalous periods) | 5 whole healthy minutes (frozen on anomaly) |
| Telemetry separation | Explicit WAF vs application counters and rates | Partially mixed in summary; no rule-owner split |
| WAF rule model | Permanent admin-managed rules + temporary `frostwatch-*` rules | Zero rules; adapter only deletes exact `frostwatch-*` |
| Safety controls | Existing Bedrock cap (12/UTC day), sandbox, Cedar, human approval, automatic rollback | Preserved unchanged |

---

## Endpoints Reused (No New Routes Required)

| Method & Path | Purpose | Changes |
|---|---|---|
| `GET /health` | Liveness, safety gates, optional Watcher heartbeat | Additive optional `watcher` summary |
| `GET /workloads/{workloadId}/metrics` | Telemetry snapshot, freshness, Watcher state, active incident/mitigation | Additive optional fields on response & `telemetry` |
| `GET /incidents` | Recent incidents (up to 20) | Unchanged |
| `GET /incidents/{incidentId}` | Full incident lifecycle detail | Unchanged |
| `POST /incidents/{incidentId}/approve` | Exact-digest human approval | Unchanged |
| `POST /incidents/{incidentId}/reject` | Exact-digest human rejection (zero writes) | Unchanged |
| `POST /workloads/{workloadId}/pause` | Kill switch | Unchanged |
| `/workloads/{workloadId}/simulations*` | Dedicated `/simulator` route API | Unchanged |

All existing fields remain intact. New fields are optional so the updated dashboard works immediately against the currently deployed backend and renders missing fields as unavailable (`—`), never `0`.

---

The optional `telemetry.live_preview` contains observed application and WAF counts for the latest sixty seconds and provisional calendar-minute chart points. Null counts indicate no received records. Preview points may change as logs arrive and are separate from the settled summary, historical aggregates and mitigation evidence. A missing preview leaves the existing settled snapshot available. Watcher health optionally reports `baseline_ready` and pending investigations with `observation_end`, `signals`, `hypotheses` and `eligible_at` (the existing settlement gate).

## Exact Additive Response Schemas

### 1. `GET /health`

```json
{
  "ok": true,
  "paused": false,
  "live_apply_enabled": false,
  "simulation_fault_enabled": false,
  "watcher": {
    "status": "healthy",
    "interval_seconds": 15,
    "last_success_at": "2026-12-19T18:00:15Z",
    "last_decision": "normal"
  }
}
```

### 2. `GET /workloads/{workloadId}/metrics`

```json
{
  "telemetry": {
    "window": {
      "start": "2026-12-19T17:59:15Z",
      "end": "2026-12-19T18:00:15Z"
    },
    "freshness": {
      "status": "fresh",
      "collected_at": "2026-12-19T18:00:16Z",
      "observation_end": "2026-12-19T18:00:15Z",
      "newest_app_log_at": "2026-12-19T18:00:14Z",
      "newest_waf_log_at": "2026-12-19T18:00:13Z",
      "age_seconds": 3,
      "lag_seconds": 1,
      "window_seconds": 60,
      "stale_threshold_seconds": 45,
      "has_data": true,
      "baseline_window_minutes": 5
    },
    "summary": {
      "window_start": "2026-12-19T17:59:15Z",
      "window_end": "2026-12-19T18:00:15Z",
      "window_seconds": 60,
      "total_incoming_requests": 42,
      "observed_requests": 40,
      "request_rate_rps": 0.7,
      "app_request_rate_rps": 0.5,
      "waf_request_rate_rps": 0.7,
      "waf_requests": 42,
      "waf_allowed": 32,
      "waf_blocked": 10,
      "waf_terminated": 10,
      "waf_rules": {
        "source": "combined",
        "permanent_rules": {
          "rule_count": 1,
          "matched_requests": 4,
          "blocked_requests": 4,
          "counted_requests": 0,
          "rules": [
            {
              "rule_id": "admin-baseline-deny",
              "owner": "admin_permanent",
              "action": "BLOCK",
              "matched_requests": 4
            }
          ]
        },
        "dynamic_rules": {
          "rule_count": 1,
          "matched_requests": 6,
          "blocked_requests": 6,
          "counted_requests": 0,
          "rules": [
            {
              "rule_id": "frostwatch-a1b2c3d4...",
              "owner": "frostwatch_dynamic",
              "scope": "login",
              "limit_per_minute": 12,
              "expires_at": "2026-12-19T18:05:15Z",
              "action": "BLOCK",
              "matched_requests": 6
            }
          ]
        }
      },
      "app_requests": 30,
      "app_success": 24,
      "app_success_rate": 0.8,
      "app_4xx": 6,
      "app_4xx_rate": 0.2,
      "app_5xx": 0,
      "app_5xx_rate": 0.0,
      "app_error_rate": 0.0,
      "app_p50_ms": 22.4,
      "app_p95_ms": 41.2,
      "app_latency_n": 30,
      "dependency_p95_ms": 18.7,
      "dependency_latency_n": 20,
      "dependency_errors": 0,
      "login_failures": 6,
      "login_outcomes": 8,
      "cart_added": 2,
      "checkout_completed": 1,
      "distinct_app_clients": 7,
      "app_requests_with_client": 30,
      "top_app_client_requests": 8,
      "sample_n": 20,
      "routes": {
        "catalog": { "...": "same RouteMetricsSummary fields" },
        "login": { "...": "same RouteMetricsSummary fields" }
      },
      "endpoint_breakdown": [
        {
          "route_group": "catalog",
          "method": "GET",
          "path_pattern": "/products",
          "app_requests": 20,
          "waf_requests": 22,
          "waf_allowed": 22,
          "waf_blocked": 0,
          "app_success": 20,
          "app_4xx": 0,
          "app_5xx": 0,
          "app_p95_ms": 38.4
        }
      ],
      "coverage": {
        "source": "owned_cloudwatch",
        "collected_at": "2026-12-19T18:00:16Z",
        "app": { "log_records_read": 30, "normalized": 30, "truncated": false, "malformed": 0, "latest_ingestion": "2026-12-19T18:00:14Z" },
        "waf": { "log_records_read": 42, "normalized": 42, "truncated": false, "malformed": 0, "latest_ingestion": "2026-12-19T18:00:13Z" },
        "joined_app_waf": 30,
        "app_without_waf_match": 0,
        "waf_without_app_match": 12,
        "waf_unjoined_allows": 2,
        "app_waf_scope_mismatches": 0,
        "app_missing_request_id": 0,
        "waf_missing_request_id": 0,
        "late_events_possible": true
      }
    },
    "minutes": [
      {
        "start": "2026-12-19T17:55:00Z",
        "end": "2026-12-19T17:56:00Z",
        "observed_requests": 14,
        "waf_requests": 14,
        "waf_allowed": 14,
        "waf_blocked": 0,
        "waf_terminated": 0,
        "app_requests": 14,
        "app_success": 14,
        "app_4xx": 0,
        "app_5xx": 0,
        "app_error_rate": 0.0,
        "app_p95_ms": 29.1,
        "app_latency_n": 14,
        "dependency_p95_ms": 19.0,
        "dependency_latency_n": 10,
        "dependency_errors": 0,
        "login_failures": 0,
        "cart_added": 1,
        "checkout_completed": 0,
        "distinct_app_clients": 5,
        "app_requests_with_client": 14,
        "top_app_client_requests": 4,
        "sample_n": 14,
        "routes": {}
      }
    ],
    "records_written": 2
  },
  "workload": { "...": "existing WorkloadConfig" },
  "paused": false,
  "watcher": {
    "status": "healthy",
    "interval_seconds": 15,
    "observation_window_seconds": 60,
    "baseline_window_minutes": 5,
    "baseline_minutes_collected": 5,
    "baseline_frozen": false,
    "last_run_at": "2026-12-19T18:00:15Z",
    "last_success_at": "2026-12-19T18:00:15Z",
    "last_decision": "normal",
    "last_error": null,
    "consecutive_failures": 0
  },
  "current_incident": {
    "incident_id": "uuid",
    "primary_type": "bot_flood",
    "severity": "medium",
    "state": "PENDING_APPROVAL",
    "opened_at": "2026-12-19T18:00:15Z",
    "approval_status": "pending",
    "approval_expires_at": "2026-12-19T18:03:15Z"
  },
  "active_mitigation": {
    "incident_id": "uuid",
    "action_id": "uuid:rate_login:12",
    "type": "waf_rate_limit",
    "route_group": "login",
    "state": "RESOLVED",
    "applied_at": "2026-12-19T18:00:40Z",
    "expires_at": "2026-12-19T18:05:40Z",
    "rule_name": "frostwatch-a1b2c3d4...",
    "rule_owner": "frostwatch_dynamic",
    "rollback_status": null
  }
}
```

Nullable values are intentional: `watcher`, `current_incident`, `active_mitigation`, `telemetry`, `waf_rules`, and `endpoint_breakdown` may be `null` or omitted when absent/unavailable. Accepted status enums: `freshness.status` (`fresh` | `delayed` | `partial` | `stale` | `missing`) and `watcher.status` (`healthy` | `degraded` | `stale` | `running` | `delayed` | `error` | `paused` | `unknown`).

---

## Accounting & Missing-Data Rules

1. **No double counting across WAF and application logs:**
   - Join app and WAF records by `gateway_request_id` (`request_id` fallback only when `gateway_request_id` is absent).
   - `waf_requests`, `waf_allowed`, `waf_blocked`, and `waf_terminated` describe edge observations independently.
   - `app_requests`, `app_success`, `app_4xx`, `app_5xx`, and `app_p95_ms` describe application observations independently.
   - `observed_requests` = `len(app) + len(waf_terminated_without_app_match)` (preserves existing semantics).
   - `total_incoming_requests` = unique deduplicated union `len(app) + len(waf_without_app_match)` when joined by `gateway_request_id` (counts unjoined WAF `ALLOW`s once without re-counting joined app requests). Never compute `app_requests + waf_requests`.
   - Note any `coverage.app_without_waf_match` or `coverage.waf_unjoined_allows` gaps alongside counts.
2. **Distinguish missing/delayed telemetry from zero traffic:**
   - `telemetry: null` → no persisted capture yet (`freshness.status = "missing"`).
   - `freshness.has_data: false` or unavailable/truncated source → missing/delayed/partial telemetry, **not** zero requests.
   - Rate and percentage fields (`app_success_rate`, `app_error_rate`, `app_4xx_rate`, `app_5xx_rate`, `request_rate_rps`, `app_p95_ms`, `dependency_p95_ms`) return `null` when their denominator/sample count is `0` or source coverage is unavailable.
   - Confirmed zero traffic requires `freshness.status === "fresh"`, `has_data === true`, and `truncated === false` for both sources.
3. **Permanent vs dynamic WAF rule classification:**
   - Rule IDs starting with `frostwatch-` classify as `frostwatch_dynamic` (temporary, rollback-managed).
   - All other explicit rule IDs (excluding `Default_Action`) classify as `admin_permanent` (never modified or removed by Frostwatch rollback).
   - Do not expose raw client IPs, headers, cookies, payloads, or query strings in rule or endpoint breakdowns. Use registered route templates only (e.g., `/products`, `/products/{id}`, `/login`).
4. **Error semantics:**
   - Preserve `{ "error": "code", "message": "..." }` and HTTP `400`, `401`, `403`, `404`, `409`, `429`, `503`.
   - Include `Retry-After` on `429` throttling responses when practical.

---

## Consolidated Backend Requirements for Codex

1. **Support rolling 60-second observation windows alongside whole-minute baseline buckets:**
   - Allow `Window` (or add a dedicated rolling-window struct) to accept second-precision UTC bounds `[end - 60s, end)` for live telemetry while preserving whole-minute UTC buckets for persisted baseline aggregates and replay history.
   - Remove the unconditional `- timedelta(minutes=1)` lag on live telemetry reads in `Runtime.investigate()` so requests entering CloudWatch appear in the rolling 60s snapshot on the next 15s cycle (while keeping baseline/replay completeness checks strict).
2. **Run Watcher every 15 seconds without breaking dedup or baseline freeze:**
   - Change the Watcher schedule cadence to 15 seconds (staying within existing EventBridge/Lambda capabilities — note EventBridge Scheduler supports sub-minute `rate(15 seconds)`, or a lightweight single-schedule/step invocation if Scheduler is unavailable in the project plan; verify against Free plan support before changing IaC).
   - Separate the **telemetry refresh** path (runs every 15s and updates `journal["telemetry"]` + `watcher_health`) from the **whole-minute baseline/incident dedup** guard (`window_end <= previous["window_end"]`), so 3 of 4 runs per minute do not silently skip telemetry updates.
   - Keep the 5-minute healthy baseline, freezing adaptation during anomalies/incidents and resuming only after consecutive healthy observations.
   - Keep existing Bedrock daily allowance (12 attempted calls/UTC day), sandbox checks, Cedar policy, human approval, and automatic rollback untouched.
3. **Emit freshness, Watcher health, and active incident/mitigation summaries:**
   - Persist a `watcher_health` record on every Watcher execution (including `normal`, `insufficient_evidence`, `cooldown`, `duplicate`, and caught errors) with `last_run_at`, `last_success_at`, `last_decision`, `last_error`, `interval_seconds`, `observation_window_seconds`, `baseline_window_minutes`, `baseline_minutes_collected`, `baseline_frozen`, and `consecutive_failures`.
   - Include `telemetry.freshness`, `watcher`, `current_incident`, and `active_mitigation` in `GET /workloads/{workloadId}/metrics` (and optional compact `watcher` in `GET /health`).
4. **Separate WAF vs application metrics & capture WAF rule activity:**
   - In `CloudWatchEvidence._read()`, record `waf_blocked` (`action == "BLOCK"`) separately from `waf_terminated`, and aggregate `terminatingRuleId` (and non-terminating `COUNT` matches if present) into `waf_rules.permanent_rules` vs `waf_rules.dynamic_rules`.
   - Cross-reference `GetWebACL` rule metadata (cached/bounded per Watcher cycle, read-only) to report rule counts, ownership class, priority, dynamic limit, and expiry. Never touch permanent admin-managed rules on apply or rollback.
   - Add `app_success` (2xx), `app_success_rate`, `app_4xx_rate`, `app_5xx_rate`, `total_incoming_requests`, `window_seconds`, `request_rate_rps`, `app_request_rate_rps`, `waf_request_rate_rps`, `summary.routes`, and template-based `endpoint_breakdown` to `summarize()` / `aggregate()`.
5. **Revisit Operator API Gateway throttling for 3-second polling:**
   - Currently `OperatorApi` uses `throttling_rate_limit=5, throttling_burst_limit=10`.
   - One dashboard tab issuing 3 parallel GETs every 3 seconds averages **1 RPS** (burst 3). Two tabs plus `/incidents/{id}` and `/simulator` polling can hit `429` bursts.
   - Recommend raising stage throttle modestly (e.g., `10 RPS / burst 20`) while keeping strict Cognito auth, CORS, and read-only GET guarantees (no probes or Bedrock calls from GETs).
   - Optionally return `telemetry`, `health` gates, `watcher`, and recent incident summary together (or add `Cache-Control: no-store` as today) — reusing `GET /workloads/{workloadId}/metrics` keeps the API small.
6. **Confirm permanent vs dynamic WAF rule coexistence and rollback safety:**
   - Verify `RegionalRateLimit.snapshot()` / `restore()` preserves all non-`frostwatch-*` rules verbatim (already implemented via rule-name prefix check, verify with a test where an admin permanent rule is present during apply and rollback).
   - Ensure dynamic rule priority never overrides or precedes permanent admin-managed rules unintentionally (evaluate whether permanent rules should hold lower priority numbers and Frostwatch rules append strictly after them — already appends `max(priority) + 1`).
7. **Ensure `GET /workloads/{workloadId}/metrics` read latency & DynamoDB bounds:**
   - Keep `GET` handlers strictly read-only against DynamoDB (no CloudWatch `filter_log_events`, no probes, no Bedrock calls from the HTTP handler) so 3-second polling stays fast and inexpensive.
   - Monitor DynamoDB write volume and CloudWatch Logs `FilterLogEvents` call rate at 4 Watcher runs/minute (~5,760/day) and keep log retention at 1 day.

## Settled telemetry coverage (additive)

The metrics response now includes freshness.coverage_state with values complete,
pending_ingestion, incomplete, pending_idle_confirmation, and unconfirmed.
The status is partial for incomplete, delayed for pending_ingestion or a fresh
Watcher window awaiting idle confirmation, stale for an old Watcher observation,
and missing when no Watcher observation is available. has_data is true only
when the observation is complete and traffic or confirmed idle is present.
Use coverage_state to explain why rates are unavailable. Partial counts are
observations, not confirmed totals. Do not substitute zero for null.

summary.coverage.app and .waf include ingestion_lag_seconds with samples, median,
and maximum (seconds from each event timestamp to its own subscription receipt).
summary.coverage.matched_ingestion_lag_seconds contains the same statistics for
matched request pairs, measured from the WAF event to receipt of both records.
freshness.lag_seconds is the maximum observed per-source event lag, or null.
These measure observed arrivals only and cannot establish latency for absent events.

Dashboard joins use a 15-second adjacent-window pad and retain strict identity,
method and route matching. WAF OPTIONS preflight and BLOCK events do not require
application records. Missing IDs, scope mismatch, malformed rows and truncated
reads remain incomplete. Unmatched valid events within 90 seconds of collection
are pending ingestion; older unmatched records are incomplete. This does not
change Watcher detection or mitigation replay eligibility. The Watcher historical
collector revisits the preceding minute when persisting the next settled minute;
late arrivals after that reconciliation can still be absent from historical charts.

The Watcher publishes direct-log lower bounds for app and blocked WAF events in the exact settled dashboard window when available. A subscription count below either bound sets summary.coverage.direct_observation_gap and prevents fresh status. No direct counts are substituted for the missing subscription records. A truncated or malformed direct capture is explicitly flagged as direct_capture_incomplete and cannot be presented as fresh.
