# Protected demo application — Antigravity/Codex handoff
This document is shared and authoritative. Frostwatch is an independent engine; Frosty Finds is a replaceable protected workload. Antigravity owns demo_store/ only. Codex owns infra, telemetry aggregation, simulator, engine, operator dashboard, integration/deploy. No two agents should edit the same files simultaneously; use separate worktrees/branches and merge deliberately.

## Antigravity deliverable
Build minimal festive e-commerce storefront (React/Vite) and Python Lambda-compatible REST backend with DynamoDB repository, plus local execution instructions. Seed fake products and fake users, use test-only credential verification and simulated cart/checkout, no payment, no external data. Don't build Frostwatch operator dashboard, agent, WAF rules, IaC, or deploy account resources. No hardcoded cloud resource IDs, secrets or AWS credentials. Lambda entrypoint and frontend build commands documented inside demo_store/README.md. Python backend must be deployable through AWS Lambda proxy integration with API Gateway REST; use a lightweight framework or plain handler. Configure base URL via VITE_API_BASE_URL.
 
## Business HTTP contract
JSON, status codes meaningful, request IDs echoed/available; error object {error, message, request_id}.
- GET /health -> {ok: true}; shallow app health.
- GET /products -> {products:[{id,name,price_minor,currency,description,stock_available}] , stale:bool, cache_age_seconds:number|null}; catalog may be cached.
- GET /products/{id} -> {product:{...}, stale:bool, cache_age_seconds:number|null} or 404.
- POST /login {username,password} -> synthetic session token or 401. Store only hashed fake credentials; do not log passwords/tokens.
- POST /cart {product_id,quantity} -> test cart; require session.
- POST /checkout -> simulated confirmation on authoritative stock check; require session. Explicit failure when dependency is unavailable, no stale stock for writes.
- Use a standard Authorization bearer session and X-Request-Id for controlled trace correlation. Optional X-Demo-Client-ID ONLY for test-run pseudonymous traffic grouping; configurable in development, never trusted as production auth or asserted IP. Do not put attacker/genuine labels in any request header or app log.
- CORS allow configured origins. Document fixture identities and request/response examples.

## Observability contract
Emit one structured JSON event per request in Lambda logs with event_type=request, schema_version=1, workload_id (env), request_id, timestamp UTC, route_group (login/catalog/cart/checkout/health), method, status, latency_ms, dependency_latency_ms (nullable), dependency_error, pseudonymous client/session identifiers when available, login_success (nullable), cart_added / checkout_completed booleans, degraded_mode, cache_age_seconds (nullable). Measure total and dependency time with monotonic clock. No raw query strings, user credentials, headers, bodies, tokens or personal data. Tell Codex if a field is unavailable.
The deployed Lambda adapter adds optional `gateway_request_id` from the API Gateway context for AWS WAF correlation. The application's existing `request_id` and response header still serve caller trace correlation.

Codex's Lambda gateway adapter also accepts an IAM-only direct invocation for a cache probe. It runs the existing storefront cached-catalog path against the durable snapshot using an ephemeral read-only repository. It returns freshness, timing and success only. The probe has no HTTP route and cannot change the persisted config or cache.
Codex queries/aggregates these structured logs and WAF logs; app does not import Frostwatch or write telemetry into core engine. Separate app DB metrics from injected delay, with fault_injected flag only in protected development diagnostics not analyst inference. The observer shouldn't need a label to recognize slow DB.

## Config / database integration
Use DynamoDB application table(s), env APP_TABLE_NAME, APP_CONFIG_TABLE_NAME, WORKLOAD_ID. Agree physical key schema with Codex before deployment: application table partition key pk, sort key sk, synthetic catalog/cart/users plus last-known-safe catalog snapshot records; config table partition key workload_id, attributes version (integer), fault_delay_ms (integer, default 0), degraded_mode (bool, default false), updated_at. Update config via conditional version. Read flags at request boundary (short bounded cache acceptable, document delay); fault injection affects the catalog repository read path, not config/cache reads, and is bounded and only locally or by authorized operator through Codex scripts. Cache last successful catalog snapshot in DynamoDB separate item/path from simulated slow repository (not process-only); return stale indicators. No stale stock for checkout. Degraded mode skips injected slow live catalog reads when safe cache exists. If no cache or stale beyond agreed configurable limit, fail gracefully; no fabricated results. Config itself is not exposed publicly; Codex owns protected feature flag writes and rollback.
Use local fake repository/config for independent development; provide deterministic seed script or data. Codex maps infrastructure outputs and IAM. Do not simulate real DynamoDB outages; this is a controlled repository latency injection.

## Acceptance handoff
Antigravity returns: exact folder paths, Lambda handler module/function, dependency manifest, endpoint examples, frontend build command/output, env list, seed method, local smoke output, known gaps. Codex reviews contract prior to deploy, wires stack and verifies real request logs, WAF, cache/config toggles. If interfaces change, update this document first; avoid last-minute divergent APIs.
