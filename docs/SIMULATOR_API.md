# Browser simulator API contract

The hosted dashboard uses the existing Operator API base URL and Cognito access token (`Authorization: Bearer <access_token>`). Readers and operators can monitor the shared workload and its simulation status. Operators can start and request cancellation. There is one active simulation per registered workload across all teammates. Existing incident approval routes and proposal digests remain unchanged.

## Routes

| Method and route | Access | Response |
|---|---|---|
| GET /workloads/{workloadId}/simulations | reader, operator | 200 `{ "simulation": null }` or the current/latest run |
| POST /workloads/{workloadId}/simulations | operator | 202 `{ "simulation": {...} }` |
| GET /workloads/{workloadId}/simulations/{simulationId} | reader, operator | 200 `{ "simulation": {...} }` |
| POST /workloads/{workloadId}/simulations/{simulationId}/stop | operator | 202 `{ "simulation": {...} }` (empty JSON object) |

Start body (all fields required): `{"scenario":"normal","mode":"live","requests":12,"rps":2}`. No client URL, route, credentials, fault delay, or request template. Slow uses a fixed 350 ms delay and requires a separate deployment gate, off by default. No live fault should be initiated without explicit owner clearance. Live apply must remain disabled for browser-managed fault runs. Offline slow generates a fixture without touching AWS configuration.

The existing `GET /health` response includes `simulation_fault_enabled` so the GUI can disable live slow selection when the effective fault gate is closed. Starts are queued for the next minute schedule; the worker publishes live request progress every five completed requests and final counts at termination.

| Scenario | Mode | Max requests | Max RPS | Evidence |
|---|---|---:|---:|---|
| normal | live or offline | 60 | 2 | Live HTTP smoke / synthetic fixture |
| flash | live or offline | 100 | 4 | Live HTTP smoke / synthetic fixture |
| slow | live (gated) or offline | 40 | 2 | Historical live dependency demonstration / synthetic fixture |
| flood | live or offline | 100 | 4 | Bounded POST login attempts using nonexistent synthetic usernames |
| scrape | live or offline | 100 | 4 | Repeated catalog GET requests from one synthetic behavior identifier |
| mixed | live or offline | 100 | 4 | Failed logins, repeated catalog reads and varied browsing |

All counts and rates must be positive integers and are additionally capped by the registered workload. Offline runs return generated event counts and never publish fixtures or ground truth into the live telemetry pipeline. The hosted worker uses four concurrent requests at most. Failed logins expect 401; 403/429 on abuse requests can indicate blocking, which must be corroborated by WAF logs. Ordinary browsing expects 200. Synthetic identifiers are app behavior proxies only. Separate genuine shopper traffic with observed distinct WAF source keys is required to clear source-IP rate proposals; the existing validator and approval workflow remain authoritative.

A run exposes `simulation_id`, `scenario`, `mode`, `requests`, `rps`, `status`, `created_at`, `updated_at`, `requested_by` (Cognito subject), `completed_requests`, `statuses` (HTTP status string to count), `fault_restored` (null for runs without a fault), and `error` (nullable machine-readable string). Statuses: `QUEUED`, `RUNNING`, `STOPPING`, `COMPLETED`, `STOPPED`, `FAILED`, `NEEDS_REVIEW`. The newest run replaces the previous terminal record. Active runs are visible to all authenticated teammates. Poll every 15–30 seconds. Cancellation stops scheduling new requests and lets in-flight work finish. A slow run is terminal only after restoration or explicit review-required state. No automatic retry of traffic.

Errors use the existing `{ "error": "code", "message": "..." }` shape. 400 invalid settings, 401 invalid token, 403 insufficient access or disabled fault gate, 404 unknown workload/run, 409 active run or workload paused, 503 backend unavailable. Start conflicts can be resolved by fetching current status. The server is authoritative for permissions and limits. Disable mutation buttons for readers and while a request is pending.

## Hosting integration

Use the existing PKCE helper with OAuth authorization-code grant and S256, scope `openid aws.cognito.signin.user.admin`, registered HTTPS redirect URI and public client ID. Keep access/refresh tokens in memory. Configure exact hosted origin for API CORS, matching Cognito callback and logout URI. Use Cognito `readers` and `operators` groups; self-registration remains disabled. No API credentials or AWS keys in the browser. The dashboard is a Vite static build (`npm ci`, `npm run build`, `dist`). Antigravity owns the UI, including login restoration, sign-out/refresh, and simulation controls. Both users observe the same workload, incidents and simulation status. Offline runs must be visibly labeled and must never be shown as live incidents.
