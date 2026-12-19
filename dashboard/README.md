# Frostwatch Operator Dashboard

Independent security and reliability operations console for **Frostwatch** (`ap-southeast-2`, workload `frosty-finds`), built with React, TypeScript, Tailwind CSS, and Recharts against [docs/INCIDENT_CONTRACT.md](../docs/INCIDENT_CONTRACT.md) and [docs/OPERATOR_RUNBOOK.md](../docs/OPERATOR_RUNBOOK.md).

---

## 1. Directory Layout

```text
dashboard/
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
      frostwatch.ts              # Shared incident, sandbox, Cedar policy, approval, execution, audit, report & auth contracts
    fixtures/
      workload.json              # Verbatim copy of config/workload.example.json
      foundationTelemetry.json   # Verbatim 12m AWS capture (.local/foundation-live-telemetry.json)
      demoTelemetry.json         # Verbatim 2m demo AWS capture (.local/demo-live-telemetry.json)
      refinementMicro.json       # Saved evaluation + sandbox output (.local/refinement-micro.jsonl)
      responseLifecycleReplay.json # Isolated response lifecycle replay generated offline via frostwatch.response.Response
      evaluationComparison.json  # Saved baseline analyst evaluation (.local/intelligence-evidence-comparison.jsonl)
      savedFixtures.ts
    services/
      cognitoAuth.ts             # Cognito Hosted UI PKCE (S256), token validation, refresh & logout
      dataLoader.ts              # JSON/JSONL capture importer, Operator API & Simulator API client
    utils/
      formatters.ts
      simulation.ts              # Scenario limits, input validation & status formatting
    components/
      TopBar.tsx
      WorkloadOverview.tsx
      TrafficSimulatorPanel.tsx  # Shared bounded traffic simulation GUI (live vs offline)
      TelemetryCharts.tsx
      IncidentList.tsx
      IncidentDetail.tsx
      LiveApiModal.tsx           # Cognito Hosted UI PKCE + access token auth modal
  tests/
    dataLoader.test.ts
```

---

## 2. Build & Run Instructions

### Local Development (Port 5174)

```powershell
cd dashboard
npm ci
npm run dev
# Serves at http://localhost:5174/ (distinct from demo_store storefront on port 5173)
```

For saved fixtures, use the Vite development server. For live operation, build the dashboard and run the local AWS-backed service as described below.

See the [operator runbook](../docs/OPERATOR_RUNBOOK.md#connect-the-dashboard) for the local live setup.

### Unit Tests & Production Build

```powershell
cd dashboard
npm test       # node --experimental-strip-types tests/dataLoader.test.ts
npm run build  # tsc -b && vite build -> dashboard/dist/
```

---

## 3. Data Provenance & Offline Modes

Every header badge and panel separates saved/mocked datasets from Live Operator API responses:

1. **Saved Sandbox Eval (`Saved Sandbox Eval (10)` — Default)**
   - Evaluation traces across `existing` (seed 7) and `held_out` (seed 81391) suites (`flash`, `flood`, `scrape`, `slow`, `mixed`), paired with captured AWS CloudWatch/WAF telemetry.
   - Displays `sandbox_results[]` counterfactual predictions (suspicious reduction, scoped legitimate collateral vs 3% threshold, avoidable live dependency reads, and isolated cache probes).
   - Labeled `SAVED FIXTURES (OFFLINE EVAL + CAPTURED AWS)`.
2. **Mock Lifecycle Replay (`Mock Lifecycle Replay (6)`)**
   - Generated offline from `frostwatch.response.Response` against mocked WAFv2 and DynamoDB config adapters (`0` AWS calls).
   - Demonstrates `PENDING_APPROVAL`, `EXPIRED`, `REJECTED`, `RESOLVED` (before/after measurements), `ROLLED_BACK`, and `NEEDS_REVIEW` escalation.
   - Clearly badged **`ISOLATED MOCK HARNESS REPLAY (NOT LIVE AWS)`**.
3. **Saved Baseline Eval (`Saved Baseline Eval (6)`)**
   - Analyst baseline comparison across `normal`, `flash`, `slow`, `flood`, `scrape`, and `mixed`.
4. **Import JSON / JSONL**
   - Loads local evaluation `.jsonl`/`.json` or telemetry `.json` artifacts in browser (`IMPORTED LOCAL ARTIFACT`).

---

## 4. Hosted Cognito Auth & Shared Traffic Simulator

Copy `.env.example` to `.env.local` (never commit secrets — only non-secret public browser endpoints):

- `VITE_OPERATOR_API_BASE_URL` (`OperatorApiUrl` stack output)
- `VITE_WORKLOAD_ID` (`frosty-finds`)
- `VITE_COGNITO_LOGIN_URL` / `VITE_COGNITO_TOKEN_URL`
- `VITE_COGNITO_CLIENT_ID` (public app client, no secret)
- `VITE_COGNITO_REDIRECT_URI` (exact registered callback / logout URI)

Tokens remain strictly in browser memory (only ephemeral PKCE verifier/state uses `sessionStorage` transiently during the OAuth redirect). `readers` monitor shared workload state, incidents, and simulation status; `operators` can also start/stop simulations, approve/reject exact proposal digests, and toggle the workload kill switch. Access tokens refresh silently in memory via `refresh_token` when issued by Cognito PKCE; **Switch Account (Hosted Logout)** clears the Cognito Hosted UI cookie for shared browsers.

The **Traffic Simulation Console** is served on its own dedicated **`/simulator`** route on the same Amplify host (`/` remains focused on monitoring, incidents, approvals, mitigation, and offline replay). Open the simulator through its direct URL; the operator dashboard has no simulator navigation or controls. `vite.config.ts` copies `dist/index.html` to `dist/simulator/index.html` so direct `/simulator` loads work on static Amplify Hosting without custom rewrite rules. Signing in from `/simulator` uses the registered root Cognito callback `/` and restores `/simulator` via transient PKCE state. The simulator's return-to-dashboard button preserves the in-memory session.

It integrates with `docs/SIMULATOR_API.md`:

- `GET /workloads/{workloadId}/simulations`
- `POST /workloads/{workloadId}/simulations` (`{ scenario, mode, requests, rps }`)
- `GET /workloads/{workloadId}/simulations/{simulationId}`
- `POST /workloads/{workloadId}/simulations/{simulationId}/stop` (`{}`)

All six scenarios support Live and Offline modes. `slow` (fixed 350 ms catalog delay) is gated in Live mode behind `EnableSimulationFault=true`, `live_apply_enabled=false`, and explicit owner clearance confirmation. Live `flood`, `scrape`, and `mixed` generate bounded failed logins and repeated catalog reads. Independent genuine shopper traffic is required for WAF collateral evidence. The backend retains only the current/latest simulation per workload; any multi-run list shown in the panel is strictly session-local to the current tab.

## 5. Deployment

The dashboard is a Vite static build (`npm ci`, `npm run build`, output in `dashboard/dist/`). Infrastructure, Cognito provisioning, API Gateway CORS/routes, and Amplify hosting are owned separately by Codex.
