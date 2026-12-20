# Frostwatch Final Integration Test Plan

End-to-end verification plan to execute **after** Codex completes and deploys the rolling telemetry and 15-second Watcher backend changes, and **only after** explicit owner authorization for live apply, fault injection, or mitigation tests.

## Preconditions & Safety Gates

- Confirm target environment is the authorized demo stack in `ap-southeast-2` with existing traffic caps (max 100 requests, max 4 RPS, max 4 concurrent requests), existing Bedrock UTC daily allowance (12 attempted calls), sandbox checks, Cedar policy, human approval, and automatic rollback enabled.
- Confirm permanent admin-managed WAF rule(s) (if configured for testing) are documented before running mitigation tests so post-rollback preservation can be verified byte-for-byte.
- Record pre-test state: `config` version, `fault_delay_ms=0`, `degraded_mode=false`, no `frostwatch_owner` / `simulation_owner`, active WAF rules list, `EnableLiveApply`, `EnableSimulationFault`, and remaining daily Bedrock call count.
- **Separate-IP requirement:** Any live IP-targeted WAF mitigation test (`bot_flood`, `scraping`, `mixed` with enforcement) **must** originate legitimate-shopper traffic and attack-simulation traffic from genuinely distinct source IPs (for example, a separate network/client host vs the hosted simulator worker). Do not treat synthetic `X-Demo-Client-ID` headers as independent IPs for WAF clearance.
- **Explicit authorization gate:** Keep `EnableLiveApply=false` and `EnableSimulationFault=false` during read-only and detection tests. Obtain written owner approval before enabling fault injection, enabling live apply, or executing any live mitigation. Restore both flags to `false` on exit.

## Latency Measurement Methodology

Do **not** assume the 3-second polling interval or 15-second Watcher interval guarantees end-to-end latency. Measure and record actual wall-clock UTC timestamps for every run:

1. **Request-to-dashboard latency:**
   - Record `t_request_sent` (client UTC timestamp immediately after HTTP response from the storefront).
   - Record `t_app_log_ingested` / `t_waf_log_ingested` (from `coverage.app.latest_ingestion` and `coverage.waf.latest_ingestion`).
   - Record `t_watcher_collected` (from `telemetry.freshness.collected_at`).
   - Record `t_dashboard_visible` (UTC timestamp when the browser UI renders the incremented count).
   - Compute:
     - `log_ingestion_lag = t_log_ingested - t_request_sent`
     - `watcher_lag = t_watcher_collected - t_log_ingested`
     - `dashboard_poll_lag = t_dashboard_visible - t_watcher_collected`
     - `end_to_end_latency = t_dashboard_visible - t_request_sent`
2. **Incident detection latency:**
   - Record `t_scenario_start` and `t_threshold_crossed` (first request crossing the anomaly threshold).
   - Record `t_incident_opened` (`incident.opened_at`) and `t_incident_visible` (timestamp rendered in dashboard).
   - Compute `detection_latency = t_incident_opened - t_threshold_crossed` and `operator_visibility_latency = t_incident_visible - t_threshold_crossed`.
3. Report median and worst-case values across repeated observations. Never substitute configured intervals for measured results.

## Test Matrix

| # | Scenario | Mode / Gate | Procedure | Expected Pass Criteria |
|---:|---|---|---|---|
| 1 | Normal storefront browsing & live visibility | Read-only (`live_apply=false`, `fault=false`) | Browse storefront (`/products`, `/products/{id}`, `/health`) at normal pace; observe dashboard polling every 3s. | Requests appear in rolling 60s window with fresh/delayed indicator updating accurately; no spurious incident; `total_incoming_requests`, `app_requests`, and `waf_requests` reconcile without double counting; measure request-to-dashboard latency. |
| 2 | Genuine flash-sale traffic | Read-only | Run bounded `flash` simulation (e.g., 48 requests at 4 RPS) via `/simulator` with healthy baseline warmed. | Traffic surge observed cleanly with endpoint breakdown (`GET /products`); classified as `genuine_surge` (or normal if under threshold) and **observe-only**; zero enforcement actions proposed or applied. |
| 3 | Bot flood detection | Read-only first; live apply only with approval & separate IPs | Run bounded `flood` simulation (48 requests at 4 RPS) against `/login`. | Expected HTTP 401s recorded; Watcher detects `login_failures` / `request_surge`; incident shows `bot_flood`, Investigation and Safety Evaluation stages; measure detection latency; zero WAF writes without approval. |
| 4 | Catalog scraping detection | Read-only first; live apply only with approval & separate IPs | Run bounded `scrape` simulation (48 requests at 4 RPS) against `/products`. | Watcher detects `catalog_concentration` / `request_surge`; incident shows `scraping`; endpoint breakdown isolates `GET /products`; zero WAF writes without approval. |
| 5 | Slow dependency detection | Fault gate required (`fault=true`, `live_apply=false`) | Obtain approval; run bounded `slow` scenario (350 ms catalog delay) over warmed baseline. | `dependency_p95_ms` and `app_p95_ms` spike distinctly; incident shows `slow_database` and `enable_cached_reads` candidate; config restores cleanly to `fault_delay_ms=0` on exit; disable fault gate afterward. |
| 6 | Mixed incident detection | Read-only first; live apply only with approval & separate IPs | Run bounded `mixed` simulation (60 requests at 4 RPS) alongside genuine browsing from a distinct source IP. | Dashboard shows both login failures and concentrated catalog reads alongside genuine requests; incident surfaces competing hypotheses honestly (or rules fallback clearly labeled if Bedrock cap exhausted/invalid). |
| 7 | WAF allowed & blocked traffic accounting | Read-only + approved block test | Send known allowed requests and trigger an approved scoped block (or permanent block rule); compare WAF logs, API response, and dashboard. | `waf_requests = waf_allowed + waf_terminated`; `waf_blocked` matches `BLOCK` actions; `total_incoming_requests` counts joined requests **once** (no `app + waf` double counting); unjoined allows/app gaps reported transparently. |
| 8 | Permanent vs dynamic WAF rule separation | Authorized test ACL with >=1 admin rule | With an admin-managed permanent rule present, inspect telemetry before, during, and after a Frostwatch-managed dynamic rule. | `waf_rules.permanent_rules` lists only admin rules; `waf_rules.dynamic_rules` lists only `frostwatch-*` rules with scope/limit/expiry; dashboard displays both groups separately with zero PII/IP exposure. |
| 9 | Human approval & successful mitigation | Authorized (`live_apply=true`, separate IPs for WAF tests) | Trigger eligible incident (`PENDING_APPROVAL`); operator clicks **Approve Exact Action** in dashboard. | Button shows `Approving...` and disables both buttons during submission; exact 64-char `proposal_digest` sent; state advances `PENDING_APPROVAL -> APPLYING -> VERIFYING`; real enforcement observed (HTTP 403 blocks for WAF rule or fresh cached reads for cache action). |
| 10 | Human rejection with zero mitigation writes | Authorized (`PENDING_APPROVAL` incident) | Operator clicks **Reject** in dashboard. | Button shows `Rejecting...`; state moves to `REJECTED`; zero WAF/config writes occur (version and rule list unchanged); dashboard confirms zero mitigation writes. |
| 11 | Expired & duplicate approvals | Authorized (`PENDING_APPROVAL` incident) | (a) Wait past 3-minute `expires_at` and attempt approve; (b) submit identical approve twice or stale digest via API. | Expired proposal is disabled in UI and rejected server-side (`EXPIRED` / `409`); duplicate/stale digest returns idempotent stored state or `409 approval_digest_mismatch` with zero duplicate target writes. |
| 12 | Kill-switch enforcement | Authorized (`live_apply=true`) | Toggle workload pause (`POST /workloads/{id}/pause` `{paused:true}`) while a proposal is pending or active. | New applies are blocked (`409 workload_paused`, Approve button disabled in UI); Reject and active rollback/TTL cleanup remain allowed; verify resume restores normal flag. |
| 13 | Recovery verification | Authorized (`VERIFYING` incident) | Maintain controlled genuine shopper probes and post-apply traffic through the verification minute. | `verification.before_after` displays complete `owned_cloudwatch` windows; WAF rule shows `owned_rule_blocks > 0` with reduced suspicious traffic and healthy shopper probes, or cache shows `>=5` fresh cached reads and p95 drop (`>=100 ms` and `>=20%`); transitions to `RESOLVED`. |
| 14 | Automatic rollback | Authorized (`RESOLVED` or forced failure) | Let TTL expire (or force unconfirmed benefit / regression with owner approval). | Transitions to `ROLLING_BACK -> ROLLED_BACK`; `rollback.status=restored` and `verification.rollback_verified=true` after reconciliation wait; dynamic `frostwatch-*` rule removed or `degraded_mode` restored to `false` while preserving `fault_delay_ms` until explicitly cleared. |
| 15 | Preservation of permanent WAF rules after rollback | Authorized test ACL with >=1 admin rule | Snapshot full WAF ACL before mitigation; inspect again after `ROLLED_BACK`. | All non-`frostwatch-*` admin-managed rules remain identical (name, priority, statement, action); only the exact `frostwatch-*` rule is removed. |
| 16 | Dashboard authentication, polling & separation | Live Cognito (`readers` + `operators` users) | Sign in via PKCE as reader and operator; open DevTools Network tab for 60s; switch incidents; sign out; verify `/` has no simulator links; load `/simulator` directly; test invalid/ID token and 429 behavior. | Polls every ~3s with **zero overlapping requests**; `readers` get 403/disabled mutation controls; `operators` see enabled controls; transient errors retain charts without showing mock data; signing out aborts in-flight requests and stops all authenticated polling immediately; `/` contains zero simulator controls or links; `/simulator` works on direct load. |

## Exit & Teardown Verification

- Record all measured latencies, HTTP status counts, incident IDs, before/after verification windows, and Bedrock calls used in `docs/STATUS.md`.
- Confirm `EnableLiveApply=false`, `EnableSimulationFault=false`, `fault_delay_ms=0`, `degraded_mode=false`, no `frostwatch-*` WAF rules remain, permanent admin rules remain untouched, and no incident is stuck in `APPLYING`, `VERIFYING`, `ROLLING_BACK`, or `NEEDS_REVIEW`.
- Do **not** destroy the stack or push changes without explicit owner authorization.
