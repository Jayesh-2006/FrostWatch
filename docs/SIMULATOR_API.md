# Simulator backend API

Authenticated operator API, using the existing Cognito access token. The workload ID is the registered deployment workload. Operators may start and stop; readers may fetch the current simulation. No URL, credentials, fault delay, or target identifiers are accepted in the request.

## Endpoints

| Method | Path | Response |
|---|---|---|
| POST | /workloads/{workloadId}/simulations | 202; accepted for immediate Lambda invocation |
| GET | /workloads/{workloadId}/simulations | 200; current/latest run or simulation: null |
| GET | /workloads/{workloadId}/simulations/{simulationId} | 200; latest run by ID, or 404 |
| POST | /workloads/{workloadId}/simulations/{simulationId}/stop | 202; cancellation requested, empty JSON body |

Only one active run per workload. A new run replaces the previous terminal run. The simulator uses the stack-bound demo URL and direct asynchronous Lambda invocation. The existing scheduled simulation invocation only recovers expired runs and restores owned faults. Direct invocation is asynchronous, so cold starts and service admission can delay the first request; QUEUED describes that brief period. An unclaimed run expires after 60 seconds. Duplicate or stale invocations cannot claim another run.

Start body (live duration-based):

```json
{"scenario":"login_abuse","mode":"live","intensity":"severe","duration_seconds":180}
```

The existing body remains supported for the original six scenarios with their original limits and offline mode. Normal allows 60 requests at up to 2 RPS, slow allows 40 at up to 2 RPS, and flash, flood, scrape and mixed allow 100 at up to 4 RPS. Offline runs generate local fixtures and never publish them into live telemetry. For example:

```json
{"scenario":"flood","mode":"live","requests":48,"rps":4}
```

The new duration API accepts live mode, a 30–360 second integer duration (default 180), and one of the following lowercase intensity identifiers.

| Intensity | Peak target RPS | In-flight limit | Default maximum requests |
|---|---:|---:|---:|
| moderate | 1 | 4 | 180 |
| high | 2 | 8 | 360 |
| severe | 3 | 12 | 540 |
| extreme | 4 | 16 | 720 |

The absolute cap is 1,440 attempts, derived from 4 RPS × 360 seconds. The actual rate depends on the latency, scenario pacing and scheduling. The current proposed storefront API Gateway stage limit is 5 RPS sustained, burst 10. Leave one RPS nominal headroom for shoppers and probes. The simulator does not deliberately exceed the configured stage cap. Increasing this ceiling requires a measured AWS capacity review.

| Scenario | Behaviour |
|---|---|
| normal | Diverse shopper journeys with browsing, successful fixture login, cart updates and clear |
| flash | Larger shopper population, rising rate and product exploration |
| flood | Concentrated automated login/catalog requests and separate shopper traffic |
| scrape | Concentrated crawler traverses real catalogue IDs and product detail routes |
| login_abuse | Repeated invalid username attempts and separate genuine shopper requests |
| checkout_abuse | Repeated invalid checkout quantities with fixture authentication and ordinary shoppers |
| slow | Predominantly catalogue reads with the existing gated 350ms fault |
| burst | Repeated 20-second busy and 10-second quiet periods |
| mixed | Alternating scraping, flood, login abuse and ordinary shopper traffic |

The normal baseline should run at moderate intensity for 360 seconds before demonstrating attacks, with minimal gap between runs. Actual baseline readiness is determined by the Watcher. Flash needs higher intensity than the baseline. Checkout abuse has no dedicated Watcher hypothesis, and short bursts or low-intensity attacks may not trigger. Checkout abuse cannot create orders; normal shoppers clear carts during the journey, and interrupted synthetic sessions/carts expire by existing TTL. All Lambda-generated requests share a limited egress identity; synthetic client IDs are demo-only. Existing mitigation gates remain authoritative.

## Progress and cancel

Example response:

```json
{
  "simulation": {
    "simulation_id": "e1ba7f4f-9947-4c8e-bec9-ff7bbd2045de",
    "scenario": "login_abuse",
    "mode": "live",
    "intensity": "severe",
    "requests": 540,
    "rps": 3,
    "concurrency": 12,
    "duration_seconds": 180,
    "status": "RUNNING",
    "created_at": "2026-12-20T05:00:00+00:00",
    "started_at": "2026-12-20T05:00:01+00:00",
    "updated_at": "2026-12-20T05:00:43+00:00",
    "requested_by": "operator-subject",
    "elapsed_seconds": 42,
    "attempted_requests": 123,
    "completed_requests": 121,
    "failed_requests": 1,
    "achieved_rps": 2.88,
    "error_rate": 0.0083,
    "statuses": {"200": 23, "401": 97, "None": 1},
    "fault_restored": null,
    "error": null,
    "stop_reason": null
  }
}
```

Use the existing Cognito PKCE flow and send the access token as Authorization: Bearer <access_token>. The existing GET /health field simulation_fault_enabled reflects the effective fault gate. Poll the specific ID every two seconds with one outstanding poll maximum. Progress is persisted approximately once per second. For duration-based runs, use elapsed_seconds / duration_seconds for the time progress bar; requests is an upper bound, not a promised count. Attempted counts dispatched HTTP attempts. Completed counts settled attempts including failures; failed is a subset of completed and counts transport failures or unexpected HTTP status. Expected abuse 401/403/429 responses remain HTTP status counts and do not automatically count as failed attempts. The rate is completed attempts per elapsed second; error rate is failed/completed. For older stored records, failed_requests and error_rate may be null, intensity custom, and timing information unavailable.

States: QUEUED, RUNNING, STOPPING, STOPPED, COMPLETED, FAILED, NEEDS_REVIEW. Stop is cooperative and idempotent. In-flight requests may complete during STOPPING; the worker restores the owned fault before a terminal state. Reasons include request_limit, duration_elapsed, operator_stop, workload_paused, worker_deadline, dispatch_failed, dispatch_expired, worker_timeout, simulation_failed, fault_restoration_failed. A completed duration-based workload may include individual request errors; all failed attempts or a legacy run with unexpected statuses are FAILED.

Errors retain the existing JSON shape with error and message properties. 401 indicates an invalid access token. 409 indicates simulation_active or workload_paused; 403 fault_disabled or operator_access_denied; 400 invalid_simulation; 503 simulation_dispatch_failed or simulation_unavailable. Slow live runs require the existing simulation fault gate and live apply disabled. NEEDS_REVIEW blocks new starts until the existing fault ownership is reconciled.

## Telemetry

Poll the existing GET /workloads/{workloadId}/metrics independently. The 60-second window is intentionally settled by 30 seconds. The dashboard joins IDs using a 15-second adjacent-window pad while keeping app completion and WAF arrival counts in their own windows. Incoming counts use WAF arrival when a matching record exists and unmatched app observations otherwise. A matching identity, method, route, ALLOW disposition and ordered timestamps are required. This dashboard correlation does not authorize mitigation.

Freshness status remains fresh, delayed, partial, stale or missing. See [Telemetry contract](TELEMETRY_API_CONTRACT.md) for additive coverage state. Never treat incomplete evidence as confirmed zero. A bounded read of 2,000 records per source per six-minute investigation permits about 5.55 request records/s theoretically; 4 RPS yields 1,440 per source, plus other traffic. Application log reads now filter to structured request events before counting toward this cap. Dashboard padded reads span 90 seconds. Truncation remains an evidence-quality failure.
