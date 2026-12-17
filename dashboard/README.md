# Frostwatch Operator Dashboard

Independent security and reliability operations console for **Frostwatch** (`ap-southeast-2`, workload `frosty-finds`), built with React, TypeScript, Tailwind CSS, and Recharts against [docs/INCIDENT_CONTRACT.md](../docs/INCIDENT_CONTRACT.md) and [docs/PROJECT_SPEC.md](../docs/PROJECT_SPEC.md).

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
      frostwatch.ts            # P1.4–P1.7 contract types + extensible P1.8–P1.12 slots
    fixtures/
      workload.json            # Verbatim copy of config/workload.example.json
      foundationTelemetry.json # 12-minute AWS aggregate snapshot
      demoTelemetry.json       # 2-minute demo AWS aggregate snapshot
      evaluationComparison.json# Saved P1.6/P1.7 synthetic scenario results
      savedFixtures.ts
    services/
      dataLoader.ts            # JSON/JSONL capture importer & optional read-only Live Operator API client
    utils/
      formatters.ts
    components/
      TopBar.tsx
      WorkloadOverview.tsx
      TelemetryCharts.tsx
      IncidentList.tsx
      IncidentDetail.tsx
      LiveApiModal.tsx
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

### Production Build

```powershell
cd dashboard
npm run build
# Output bundle written to dashboard/dist/
```

---

## 3. Data Provenance & Integration Modes

The dashboard strictly distinguishes saved/offline artifacts from live API data in the header bar, KPI badges, charts, and incident panels:

1. **Saved Fixtures + Captured AWS Snapshots (Default)**
   - **Incidents & Watcher Evaluations** use saved results from six synthetic scenarios (`normal`, `flash`, `slow`, `flood`, `scrape`, `mixed`), labeled `SAVED FIXTURE`.
   - **Telemetry Time-Series** uses minute aggregates, collection coverage, and UTC timestamps from the foundation (12m `09:31Z–09:43Z`) and demo (2m `09:41Z–09:43Z`) runs, labeled `CAPTURED AWS SNAPSHOT (STATIC)`. Keep the raw inputs and local evaluation transcripts under `.local/`.
   - **Registered Workload**: Verbatim snapshot of `config/workload.example.json`.
2. **Import Local JSON / JSONL (`Import JSON / JSONL` button)**
   - Loads any output emitted by `python -m scripts.investigate evaluate` / `capture` / `live` (`.jsonl` or `.json`) or `python -m scripts.telemetry` (`.json`) directly in the browser, labeled `IMPORTED LOCAL ARTIFACT`.
3. **Optional Live Operator API Polling (`Connect Live API` or `VITE_OPERATOR_API_BASE_URL`)**
   - Read-only polling client matching [docs/PROJECT_SPEC.md](../docs/PROJECT_SPEC.md) section 7:
     - `GET /health` -> `{ ok: boolean, paused?: boolean }`
     - `GET /workloads/{workload_id}/metrics` -> `TelemetryCapture` (or `{ telemetry, workload }`)
     - `GET /incidents` -> `IncidentRecord[]` (or `{ incidents: IncidentRecord[] }`)
   - Supports Bearer token (`Authorization: Bearer <token>`) held in memory only (never persisted to `localStorage` or logs).

---

## 4. Extensibility for P1.8–P1.12

Per [docs/INCIDENT_CONTRACT.md](../docs/INCIDENT_CONTRACT.md), candidate actions are rendered strictly as **drafts** (`DRAFT PROPOSALS ONLY — NOT EXECUTED`). When downstream batches add optional fields to `IncidentRecord` (`validation`, `policy`, `approval`, `execution`, `verification`, `audit_events`), `IncidentDetail.tsx` automatically renders those values; when absent, the dashboard explicitly marks those stages as pending P1.8–P1.12 implementation with disabled approval controls and zero fabricated impact estimates.

---

## 5. Verification Results

### Observed Local Verification (2026-12-17)

1. **Dashboard Unit & Contract Tests (`npm test` -> `node --experimental-strip-types tests/dataLoader.test.ts`)**:
   - **4/4 tests passed** in 42.9 ms:
     - Verifies all 6 saved fixture rows (`evaluationComparison.json`) conform to `INCIDENT_CONTRACT.md` v1 (`schema_version: 1`, `traffic`/`login`/`catalog` evidence blocks, `observe` baseline option, unique UI keys when sharing deterministic `incident_id`).
     - Verifies `parseImportedText` parses P1.4 telemetry captures (`foundationTelemetry.json`) and preserves optional additive P1.8–P1.12 fields (`validation`, `policy`, etc.).
     - Verifies `parseImportedText` rejects empty, malformed JSON, and non-Frostwatch JSON inputs.
     - Verifies `formatters.ts` null-safe formatting and baseline delta calculations.
2. **TypeScript & Vite Production Build (`npm run build` -> `tsc -b && vite build`)**:
   - Passed with zero TypeScript/build errors (`2006 modules transformed`, built in `22.78s`):
     - `dist/index.html` (`0.84 kB`)
     - `dist/assets/index-CRaquTw_.css` (`23.71 kB`)
     - `dist/assets/index-DqLBaSll.js` (`693.88 kB`)
3. **Preview Bundle HTTP Probe & Known Limitations**:
   - Live `vite preview` serving of `dist/index.html` and built JS/CSS assets verified via local HTTP check (`200 OK`).
   - Live Operator API polling (`GET /health`, `/workloads/{id}/metrics`, `/incidents`) and interactive Chrome DevTools verification remain untested against a running P1.12/P1.13 Operator API because P1.8–P1.14 are not yet deployed; the dashboard explicitly displays saved fixtures and captured snapshots with provenance badges.

