# Frostwatch Operator Dashboard

Independent security and reliability operations console for **Frostwatch** (`ap-southeast-2`, workload `frosty-finds`), built with React, TypeScript, Tailwind CSS, and Recharts against [docs/INCIDENT_CONTRACT.md](../docs/INCIDENT_CONTRACT.md) and [docs/OPERATOR_RUNBOOK.md](../docs/OPERATOR_RUNBOOK.md).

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
      cognitoAuth.ts             # Cognito Hosted UI S256 PKCE OAuth2 client, JWT access-token decoder & session helpers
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

To pre-populate the Operator API endpoint and Cognito Hosted UI configuration locally without modifying source files, set `VITE_*` variables in process environment or an uncommitted `.env.local` (never commit secrets or tokens). See [`.env.example`](.env.example).

The current AWS deployment supports this local origin and callback. See the [operator runbook](../docs/OPERATOR_RUNBOOK.md#connect-the-dashboard) for the exact stack-output setup. Vite requires port 5174 so Cognito and API Gateway see the registered origin.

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

## 4. Cognito Authentication & Live Operator API Integration

### Authentication Flow

- **Cognito Authorization Code + S256 PKCE**:
  - Redirects to Cognito `OperatorLoginUrl` (`/oauth2/authorize`) with `response_type=code`, `scope=openid aws.cognito.signin.user.admin`, `code_challenge_method=S256`, random `code_challenge`, and `state`.
  - Exchanges the returned authorization `code` at `OperatorTokenUrl` (`/oauth2/token`).
  - Only transient PKCE verifier/state is written to `sessionStorage` during the OAuth redirect and removed immediately after exchange.
- **Access Token Enforcement (`token_use=access`)**:
  - Sends Cognito **access tokens** (`Authorization: Bearer <access_token>`) on all Operator API calls.
  - Decodes JWT claims in memory and immediately rejects ID tokens (`token_use=id`) or expired JWTs before requests are sent.
  - Tokens are held strictly in React state (in memory only) and cleared automatically on expiration, `HTTP 401`, or **Sign Out** (with best-effort `POST /oauth2/revoke` for any in-memory refresh token).
- **Polling Guardrails**:
  - Minimum polling interval is **30 seconds** (`30s`, `60s`, or `120s`).
  - Recurring polling stops immediately on `HTTP 401` (session expiration), `HTTP 403` on reads, **Sign Out**, or when `document.hidden` is true.
  - Empty live telemetry (`telemetry: null`) and empty live incident lists (`incidents: []`) render truthfully without falling back to stale fixture values.

### Operator API Endpoints & Permission Matrix

| Endpoint | Method | Role Required | Dashboard Behavior |
|---|---|---|---|
| `/health` | `GET` | `readers` or `operators` | Reads `{ ok, paused, live_apply_enabled }` and prominently displays backend `live_apply_enabled` state. |
| `/workloads/{id}/metrics` | `GET` | `readers` or `operators` | Reads `{ telemetry, workload, paused }`; supports `telemetry: null` before first capture. |
| `/incidents` | `GET` | `readers` or `operators` | Lists up to 20 recent live incidents. |
| `/incidents/{id}` | `GET` | `readers` or `operators` | Loads detailed projection on selection; surfaces `401`/`403`/`404`/`503` errors honestly. |
| `/incidents/{id}/approve` | `POST` | `operators` only | Sends `{ proposal_digest }`. Disabled unless role is `operators`, `live_apply_enabled === true`, `paused !== true`, state is `PENDING_APPROVAL`, and approval window has not expired. |
| `/incidents/{id}/reject` | `POST` | `operators` only | Sends `{ proposal_digest }`. Enabled for `operators` on unexpired `PENDING_APPROVAL` incidents even when `live_apply_enabled === false`. |
| `/workloads/{id}/pause` | `POST` | `operators` only | Sends `{ paused }`. Disabled for `readers` with explanatory UI hint. |

---

## 5. Deployment Preparation (AWS Amplify Hosting, Cognito & CORS)

The dashboard produces a static SPA bundle under `dashboard/dist/` (`npm ci && npm run build`) suitable for **AWS Amplify Hosting** without exposing credentials or tokens.

### AWS Amplify Hosting Configuration

- **Monorepo App Root**: `dashboard`
- **Build specification (`amplify.yml`)**:
  ```yaml
  version: 1
  applications:
    - appRoot: dashboard
      frontend:
        phases:
          preBuild:
            commands:
              - npm ci
          build:
            commands:
              - npm run build
        artifacts:
          baseDirectory: dist
          files:
            - '**/*'
        cache:
          paths:
            - node_modules/**/*
  ```
- **Amplify Build Environment Variables (all public/non-secret `VITE_*` settings)**:
  - `VITE_OPERATOR_API_BASE_URL` — Deployed `OperatorApiUrl` (e.g. `https://7ys8ea14gc.execute-api.ap-southeast-2.amazonaws.com/operator/`)
  - `VITE_WORKLOAD_ID` — `frosty-finds`
  - `VITE_COGNITO_LOGIN_URL` — Stack output `OperatorLoginUrl` (`https://<domain>.auth.ap-southeast-2.amazoncognito.com/oauth2/authorize`)
  - `VITE_COGNITO_TOKEN_URL` — Stack output `OperatorTokenUrl` (`https://<domain>.auth.ap-southeast-2.amazoncognito.com/oauth2/token`)
  - `VITE_COGNITO_CLIENT_ID` — Stack output `OperatorClientId`
  - `VITE_COGNITO_REDIRECT_URI` — Exact hosted callback URL, e.g. `https://<branch>.<app-id>.amplifyapp.com/`
- **Never** add passwords, client secrets, AWS credentials, or bearer tokens to `VITE_*` variables.

### Cognito Callback & Sign-Out URL Requirements

- **Callback URL (`OperatorCallbackUrl`)**: Cognito OAuth App Client requires the exact origin + trailing slash (`https://<branch>.<app-id>.amplifyapp.com/` for Amplify Hosting, or `http://localhost:5174/` for local verification).
- **Important backend template constraint**: `infrastructure/operator_stack.py` currently accepts a single `OperatorCallbackUrl` string parameter (`callback_urls=[callback.value_as_string]`) and does not declare `logout_urls`.
  - Setting `--operator-callback https://<branch>.<app-id>.amplifyapp.com/` for production replaces `http://localhost:5174/` unless Codex updates `OperatorStack` to accept an allowed callback URL list.
  - Because `logout_urls` is omitted on the Cognito client, client-side **Sign Out** clears all in-memory tokens immediately and performs a best-effort `POST /oauth2/revoke` for any refresh token rather than redirecting to `/logout?logout_uri=...`.
  - The Cognito hosted sign-in cookie can still be active after local sign-out. Close the private browser session between operator identities during a demonstration.

### Backend CORS Changes Required for Hosting

- **Exact Origin Match (`OperatorOrigin`)**: `infrastructure/operator_stack.py` and `infrastructure/operator_api.py` currently configure Gateway responses and Lambda `OPTIONS` / `Access-Control-Allow-Origin` against a single exact string parameter `OperatorOrigin` (default `http://localhost:5174`, no trailing slash).
- To host the dashboard on Amplify Hosting, Codex must either:
  1. Deploy the stack update with `--operator-origin https://<branch>.<app-id>.amplifyapp.com` and `--operator-callback https://<branch>.<app-id>.amplifyapp.com/`, **or**
  2. Extend `infrastructure/operator_api.py` and API Gateway response configuration if both `http://localhost:5174` and the Amplify origin need simultaneous access.
- Required CORS headers already emitted for the allowed origin: `Access-Control-Allow-Methods: GET,POST,OPTIONS` and `Access-Control-Allow-Headers: Authorization,Content-Type`.
