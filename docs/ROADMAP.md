# Phase 1 roadmap — Frostwatch

## Closing state

Implementation and the focused integration audit are complete. The storefront and operator backend remain deployed in Sydney with live apply disabled. The operator dashboard runs locally with Cognito and the deployed API. Live telemetry, the read-only API, and scheduled worker activity were verified. The positive decision, recovery and rollback paths were demonstrated in isolation. Live incident detail on a stored incident, successful operator writes, real enforcement and measured live recovery remain outside the verified results. See the [closure report](CLOSURE_REPORT.md) and [status record](STATUS.md).

The original milestone targets below remain as planning history.

## Approved core engine improvements

| Improvement | Acceptance evidence |
|---|---|
| Complete transient replay history | High-volume bounded local evidence retains all replay observations while persisted sampling stays capped. Truncated, missing or unjoinable rate history fails closed. Scheduled and CLI investigations use the same representation. |
| Consistent rate scope | Shared method, exact path and descendant matching drives planning, replay and WAF rule construction. Local regression checks cover included and excluded requests. |
| Mitigation comparison | Up to three bounded rate drafts per eligible scope, identical replay evidence, deterministic safety-aware selection independent of catalogue order, and recorded rationale. Observe when no candidate passes. |
| Reliable detection | Configured thresholds, healthy baseline freeze and conservative recovery, consecutive anomaly tracking, mechanism-aware cooldown, and preserved offline controls. |

Verification is local and bounded. The existing Analyst, model participation requirement, policy, approval, execution and rollback remain in place. Deployment and live apply remain outside this work. Further investigation-agent capabilities require a separate review.

Batch IDs are logical milestones, not approval boundaries. User can select any contiguous range in one Codex session. Execute continuously; status updates are documentation, not a reason to stop. Tiny smoke checks during builds; consolidated live evaluation P1.14. If a prerequisite is blocked, record it, complete safe independent work, stop only for required authorization or irreducible dependency. No account upgrades, broad privileges or false success.

| ID | Owner / implementation | Deliverable / minimal evidence |
|---|---|---|
| P1.0 | Codex: read AGENTS and docs; verify AWS project/region/identity, service rights, model, deployment strategy; inspect user repo; scaffold interfaces and agreed names | Auth/deployment feasibility recorded; contracts available; no secrets |
| P1.1 | Codex: CDK initial stack, REST API, Lambda, WAF, app tables, CloudWatch, scoped roles, stack outputs, seed/deploy/destroy scripts; minimal placeholder handler if app not ready | Repeatable synth/deploy; working API and associated owned WAF; actual IDs in private outputs, not public docs |
| P1.2 | Antigravity: demo_store backend + storefront per DEMO_APP_CONTRACT. Codex: integration wiring and real deploy, cache/config and seed verification | Browse/login/cart/checkout demo; protected fault control; cache response; exact handler and schema handoff |
| P1.3 | Codex: bounded async simulator with seeded normal/flood/scrape/flash/mixed profiles, dependency slow scenario through authorized config; operate only on configured own endpoint | Scenarios send real requests; local evaluator records truth separately |
| P1.4 | Codex: structured log reader + WAF data, bounded request samples, aggregation (including p95), baseline input, TTL, query windows | One useful live aggregate; no double count; no secrets |
| P1.5 | Codex: scheduled watcher, warmed rolling baseline, features, initial hypothesis, incident dedup and cooldown, unknown/mixed/genuine controls | Detect anomalies; normal doesn't continuously trigger; record evidence |
| P1.6 | Codex: Strands Bedrock read-only tools, structured analyst findings, evidence validation, rule fallback, bounded inference | Live model call with evidence and validated JSON, or explicitly labeled blocker/fallback |
| P1.7 | Codex: restricted action schema/catalogue, candidate planning, observe/no-op, validate parameters | Candidate list for all three incident types; no arbitrary action |
| P1.8 | Codex: timestamp-aware replay with estimates and coverage, compare candidates, database cache/fallback probe, optional WAF Count observation | Candidate impact comparison; unknown rejected; sample labels not used |
| P1.9 | Codex: Cedar deny-by-default, static guard, final evaluation, proposal digest/expiry, policy error denial | Unsafe checkout/global action denied; reasonable candidate pending approval |
| P1.10 | Codex: real WAF scoped rule update, app config adapter, snapshot, idempotent execution, conditional writes, ownership | Observable real enforcement and rollback metadata |
| P1.11 | Codex: before/after measurements, verifier, rollback owned rules/config, incident report, failure handling | Demonstrated success/failure path; restoration verified or failure reported |
| P1.12 | Codex: Step Functions orchestration, conditional state, authenticated callbacks, reject/expire/kill switch, audit | One continuous approved incident completes; no double execution, rejected never applies |
| P1.13 | Codex: React operator dashboard, authenticated API, Cognito, Amplify (or permitted secure hosting), polling, incident/evidence/candidate/approval/rollback timeline | Working operator UI connected to deployed backend; no fake production metrics |
| P1.14 | Codex: end-to-end deployment, controlled eval, bug fixes, README, architecture and demo run commands, costs/teardown | Results matrix incl all primary incidents and controls, verification/rollback and honest limitations |

## Groupings and sequencing
Group A P1.0–P1.4; Group B P1.5–P1.9; Group C P1.10–P1.12; Group D P1.13–P1.14. User chooses batch ranges.
Antigravity can start in parallel immediately from DEMO_APP_CONTRACT; Codex need not wait for frontend and may use an explicitly labeled minimal placeholder handler for stack/telemetry development. Do not mark P1.2 complete until real demo app is integrated. Agree config/table contract first and merge before integration deployment. Build one actual bot-flood vertical slice early (temporarily implement minimal pieces through P1.12), then scraping/slow DB reuse. If doing many batches in a single task, avoid duplicating work or changing ownership.

## Suggested timebox (IST)
- Dec 17: A, delegate app, deploy minimal shop/WAF and telemetry; assess permission/model risk.
- Dec 18: B and first end-to-end bot path, real action, validator comparison.
- Dec 19: C, remaining scenarios, D dashboard; freeze scope in evening.
- Dec 20: P1.14 end-to-end checks, recording and submission well before deadline.

## P1.14 integration matrix
Normal => no spurious enforcement; flood => scoped WAF mitigation observed; scraping => scoped mitigation; slow dependency => latency signals and safe cached read; flash sale => observe, no automatic restriction; mixed => preserve controlled genuine traffic while restricting abusive requests; unknown/unsafe/rejected => no enforcement; expired/double approval => no repeated change; failed mitigation => restored owned config/rules; pause => no new apply, rollback remains possible. Report exact scenario size and observed metrics, separate local vs live. A small set of meaningful tests beats exhaustive framework work. Verify permissions and deployment early; do not attempt live traffic against third parties.

## Closeout evidence

- P1.12 uses the DynamoDB journal, Step Functions approval callback, and EventBridge cleanup. Verification and TTL cleanup keep their original snapshot and ownership checks.
- P1.13 aligns the deployed API contract with the existing dashboard client. Dashboard sign-in UX and any new dashboard hosting remain with Antigravity. See the [operator runbook](OPERATOR_RUNBOOK.md).
- P1.14 separates local response and scenario evidence from AWS read-only checks in [STATUS.md](STATUS.md). Live apply stays disabled pending explicit authorization for the controlled demonstration.

## Cut order
Defer Phase 2 entirely; optional shadow validation, memory, extra action types, animation, additional auth/UI polish, separate LLM report if necessary. Don't drop core human approval, deterministic execution boundaries, rollback, three scenarios or real WAF without explicit scope change. Demo should emphasize mitigation comparison and actual post-approval recovery.
