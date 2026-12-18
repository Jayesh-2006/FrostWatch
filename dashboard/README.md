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

## 4. Local live operator

Build the dashboard and start the local operator from the repository root:

```powershell
npm --prefix dashboard ci
npm --prefix dashboard run build
python -m scripts.operator_local
```

Open `http://localhost:5174/` and select **Connect Live**. The backend uses the existing authenticated AWS profile for reads, exact proposal decisions and pause. No user registration or sign-in is required. The backend serves the dashboard and `/operator` API together on loopback, checks the local browser origin for mutation requests, and records the AWS caller in the existing decision journal. Approve and reject use the same Response/Cedar lifecycle as the deployed API. The public API remains protected by its existing authorization configuration.


## 5. Deployment

The local dashboard is served by `python -m scripts.operator_local`. The hosted storefront is a separate application. See the [operator runbook](../docs/OPERATOR_RUNBOOK.md) for the controlled live demonstration.
