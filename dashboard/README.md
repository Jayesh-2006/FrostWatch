# Frostwatch Operator Dashboard

Independent security and reliability operations console for **Frostwatch** (`ap-southeast-2`, workload `frosty-finds`), built with React, TypeScript, Tailwind CSS, and Recharts against [docs/INCIDENT_CONTRACT.md](../docs/INCIDENT_CONTRACT.md), [docs/PROJECT_SPEC.md](../docs/PROJECT_SPEC.md), and [docs/STATUS.md](../docs/STATUS.md).

---

## 1. Directory Layout

```text
dashboard/
  .env.example
  .gitignore
  README.md
  index.html
  package.json
  postcss.config.js
  tailwind.config.js
  tsconfig.json
  vite.config.ts
  src/
    App.tsx
    index.css
    main.tsx
    types/
      frostwatch.ts              # P1.4–P1.11 contract schemas (sandbox, policy, approval, execution, verification, rollback, audit, report)
    fixtures/
      workload.json              # Verbatim copy of config/workload.example.json
      foundationTelemetry.json   # Verbatim 12m AWS capture (.local/foundation-live-telemetry.json)
      demoTelemetry.json         # Verbatim 2m demo AWS capture (.local/demo-live-telemetry.json)
      refinementMicro.json       # Verbatim P1.8 eval + sandbox output (.local/refinement-micro.jsonl)
      responseLifecycleReplay.json # Isolated P1.9–P1.11 mock target replay generated via frostwatch.response.Response
      evaluationComparison.json  # Verbatim P1.6/P1.7 baseline (.local/intelligence-evidence-comparison.jsonl)
      savedFixtures.ts
    services/
      dataLoader.ts              # JSON/JSONL capture importer & authenticated Operator API client
    utils/
      formatters.ts
    components/
      TopBar.tsx
      WorkloadOverview.tsx
      TelemetryCharts.tsx
      IncidentList.tsx
      IncidentDetail.tsx
      LiveApiModal.tsx
  tests/
    dataLoader.test.ts
```

---

## 2. Build & Run Instructions

### Local Development

```powershell
cd dashboard
npm ci
npm run dev
# Opens on http://localhost:5174 (distinct port from demo_store storefront on 5173)
```

### Unit Tests & Production Build

```powershell
cd dashboard
npm test       # node --experimental-strip-types tests/dataLoader.test.ts
npm run build  # tsc -b && vite build -> dashboard/dist/
```

---

## 3. Data Provenance & Datasets

Every panel and badge distinguishes saved/mocked fixtures from live AWS API results:

1. **Saved P1.8 Evaluation + Sandbox (`P1.8 Eval + Sandbox (10)` — Default)**
   - Verbatim `.local/refinement-micro.jsonl` across `existing` (seed 7) and `held_out` (seed 81391) suites (`flash`, `flood`, `scrape`, `slow`, `mixed`), paired with `.local/foundation-live-telemetry.json` / `.local/demo-live-telemetry.json`.
   - Displays `sandbox_results[]` counterfactual predictions (suspicious reduction, scoped legitimate collateral vs 3% gate, cache read avoidance, and isolated cache probes).
   - Labeled `SAVED FIXTURES (OFFLINE EVAL + CAPTURED AWS)`.
2. **Isolated P1.9–P1.11 Mock Lifecycle Replay (`P1.9–P1.11 Mock Lifecycle (6)`)**
   - Generated offline from `frostwatch.response.Response` + `RegionalRateLimit` / `CachedReads` with mocked `Waf` and `Table` adapters (`0` AWS calls).
   - Demonstrates `PENDING_APPROVAL`, `EXPIRED`, `REJECTED` (Cedar `Forbid`), `RESOLVED` (before/after `Measurements` recovery), `ROLLED_BACK` (shopper regression), and `NEEDS_REVIEW` (config version drift during restore).
   - Unmistakably badged **`ISOLATED MOCK HARNESS REPLAY (NOT LIVE AWS)`** with a banner warning operators it is not live AWS execution.
3. **P1.6/P1.7 Baseline (`P1.6/P1.7 Baseline (6)`)**
   - Preserves `.local/intelligence-evidence-comparison.jsonl` (`normal`, `flash`, `slow`, `flood`, `scrape`, `mixed`).
4. **Import Local JSON / JSONL (`Import JSON / JSONL`)**
   - Parses `scripts.investigate` `.jsonl`/`.json` or `scripts.telemetry` `.json` files in browser (`IMPORTED LOCAL ARTIFACT`).

---

## 4. Authenticated Operator API Integration Contract (P1.12–P1.14)

When connected via `Connect Live API` (or `VITE_OPERATOR_API_BASE_URL` + Cognito Bearer JWT held in memory only), the dashboard uses the exact contract in [docs/PROJECT_SPEC.md](../docs/PROJECT_SPEC.md) section 7 and [docs/INCIDENT_CONTRACT.md](../docs/INCIDENT_CONTRACT.md):

| Endpoint | Method | Purpose | Request / Auth Notes |
|---|---|---|---|
| `/health` | `GET` | API health & pause status | Returns `{ ok: boolean, paused?: boolean }`. |
| `/workloads/{id}/metrics` | `GET` | Telemetry window & workload metadata | Returns `TelemetryCapture` (or `{ telemetry, workload, paused }`). |
| `/incidents` | `GET` | Active & historical incidents | Returns `IncidentRecord[]` or `{ incidents: IncidentRecord[] }`. |
| `/incidents/{id}` | `GET` | Full incident projection (`Response.get`) | Returns `IncidentRecord` (or `{ incident }`). |
| `/incidents/{id}/approve` | `POST` | Approve exact mitigation | Bearer JWT required. Body: `{ "proposal_digest": "<sha256>" }`. |
| `/incidents/{id}/reject` | `POST` | Reject proposed mitigation | Bearer JWT required. Body: `{ "proposal_digest": "<sha256>" }`. |
| `/workloads/{id}/pause` | `POST` | Toggle agent kill switch | Bearer JWT required. Body: `{ "paused": boolean }`. |

- **CORS & Auth Requirements for Codex (P1.12–P1.14)**:
  - Operator API must allow the dashboard origin in `Access-Control-Allow-Origin` and allow headers `Authorization, Content-Type`.
  - Dashboard never simulates execution, approval, or recovery in live mode; errors from `/approve`, `/reject`, or `/pause` render verbatim.
  - Approval buttons are only enabled when `provenance === "live_api"`, a Bearer token is supplied, `incident.state === "PENDING_APPROVAL"`, `approval.status === "pending"`, and `Date.now() < approval.expires_at`.

---

## 5. Verification Results & Remaining Requirements

### Observed Local Verification (2026-12-17)

1. **Unit & Contract Tests (`npm test` -> `node --experimental-strip-types tests/dataLoader.test.ts`)**:
   - **5/5 tests passed** in 87.17 ms:
     - Verifies all 10 P1.8 `refinementMicro.json` rows (`existing` + `held_out` suites, `sandbox_results` rate replay estimates & isolated cache probes).
     - Verifies all 6 P1.9–P1.11 `responseLifecycleReplay.json` lifecycle states (`PENDING_APPROVAL`, `EXPIRED`, `REJECTED`, `RESOLVED`, `ROLLED_BACK`, `NEEDS_REVIEW`), `before_after` measurements, `rollback`, `audit_events`, and `incident_report`, plus `Whiteout` snow-level escalation on `NEEDS_REVIEW`.
     - Verifies `parseImportedText` telemetry JSON import and malformed/unknown JSON error handling.
     - Verifies `submitOperatorDecision` and `toggleWorkloadPause` require an authenticated bearer token, send `{ proposal_digest }` / `{ paused }` to the exact contract routes, and propagate API errors without faking success.
     - Verifies null-safe formatting, delta math, and approval window countdown expiry.
2. **TypeScript & Vite Production Build (`npm run build` -> `tsc -b && vite build`)**:
   - Passed with zero TypeScript/build errors (`2008 modules transformed`, built in `17.63s`):
     - `dist/index.html` (`0.84 kB`)
     - `dist/assets/index-DaN0swOy.css` (`27.25 kB`)
     - `dist/assets/index-9Mb1lGYU.js` (`840.86 kB`)
3. **Preview Bundle HTTP Probe**:
   - Served `dist/` via `vite preview` on `127.0.0.1:4174` and verified `200 OK` on `index.html`, `dist/assets/index-9Mb1lGYU.js`, and `dist/assets/index-DaN0swOy.css`.
4. **Remaining Requirements & Known Limitations**:
   - **Interactive browser verification pending.** Chrome DevTools remote debugging was unavailable for the recorded check.
   - **P1.12–P1.14 Operator API Integration Pending**: Live API polling, Cognito JWT sign-in, `/approve`, `/reject`, and `/pause` await Codex's P1.12–P1.14 Operator API deployment and CORS configuration.

