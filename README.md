# Frostwatch

Frostwatch collects application and edge telemetry, investigates anomalies, and proposes scoped mitigations for the Frosty Finds demo workload. Operators review evidence and sandbox estimates through an authenticated API. Approved actions pass a final Cedar policy check and have a durable execution journal, recovery checks, and time-bound cleanup.

| Directory | Responsibility |
|---|---|
| `frostwatch/` | Telemetry, Watcher, Analyst, mitigation planning and sandboxing, Cedar policy, response journal, and recovery verification |
| `infrastructure/` | Python CDK, AWS resource bindings, scoped WAF and cache adapters, and the demo’s Lambda integration |
| `config/` | Example workload registration with semantic route groups and evidence limits |
| `simulator/` | Capped live smoke traffic and offline scenario fixtures |
| `scripts/` | Deployment, app packaging, storefront publishing, and telemetry commands |
| `demo_store/` | Antigravity’s standalone storefront and API |
| `dashboard/` | Operator UI with saved telemetry aggregates, incident evaluation fixtures, mock response lifecycle, and an Operator API client |

## Local setup

Install Git, Python 3.12, and Node.js 22 with npm. Clone the private repository using your own GitHub access. The commands below use PowerShell and start at the repository root. Check that `python --version` reports 3.12 before creating the virtual environment. The local demo uses SQLite and saved fixtures and needs no AWS credentials.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt -r demo_store/backend/requirements.txt
.\.venv\Scripts\python.exe -m scripts.investigate evaluate
```

The evaluation command prints six synthetic scenario results using the rules-based Analyst. To run both synthetic suites with an isolated cache probe, use `.\.venv\Scripts\python.exe -m scripts.investigate evaluate-refinement --probe-local-cache`. To run the interactive demo, open three terminals at the repository root.

**Store API**

```powershell
Set-Location demo_store/backend
$env:STORAGE_BACKEND = 'local'
$env:AUTO_SEED_LOCAL = 'true'
$env:ENABLE_DEV_CONFIG_API = 'false'
..\..\.venv\Scripts\python.exe -m app.local_server --host 127.0.0.1 --port 8000
```

The API seeds the local catalog and synthetic users automatically. Visit [API health](http://127.0.0.1:8000/health) to check it, and use the [fixture accounts](demo_store/README.md#synthetic-fixture-customer-accounts-test-only) to try login and simulated checkout. The backend reads process environment variables directly. Its `.env.example` documents the supported settings.

**Storefront**

```powershell
Set-Location demo_store/frontend
npm ci
$env:VITE_API_BASE_URL = 'http://127.0.0.1:8000'
npm run dev
```

Open the [storefront](http://localhost:5173). If a port is occupied, use the address Vite prints.

**Operator dashboard**

```powershell
Set-Location dashboard
npm ci
npm run dev
```

Open the [dashboard](http://localhost:5174). The built-in views contain sandbox results, isolated lifecycle cases and baseline comparisons. They load checked-in JSON on a fresh clone. See the [operator runbook](docs/OPERATOR_RUNBOOK.md) for Cognito sign-in and live dashboard setup.

## Verify a clean checkout

Run these checks after installing the Python requirements. `npm ci` installs from each committed lockfile. Each UI build writes to its own ignored `dist/` directory.

```powershell
Push-Location dashboard
npm ci
npm test
npm run build
Pop-Location

Push-Location demo_store/frontend
npm ci
npm run build
Pop-Location

Push-Location demo_store/backend
..\..\.venv\Scripts\python.exe -m unittest discover -s tests
Pop-Location
```

## Collaborate safely

Use a feature branch and open a pull request into `main`. Keep changes within the ownership boundaries in [AGENTS.md](AGENTS.md) and update the [handoff contract](docs/DEMO_APP_CONTRACT.md) when changing a shared interface.

Keep AWS login data in your own CLI profile and deployment outputs, raw captures, and model traces in the ignored `.local/` directory. Commit placeholder-only `.env.example` files and reviewed dashboard fixtures. Keep secrets out of all `VITE_*` variables because Vite exposes those values to the browser.

## Deploy the foundation

Coordinate deployment with the integration owner before running these commands against the shared AWS project.

Use the existing `winterhack` login profile. Confirm Sydney (`ap-southeast-2`) in AWS Settings under **View all projects → Overview → Additional Info → Region**. Check credits under **AWS Settings → Billing**. [AWS Settings](https://settings.aws.com/)

From the repository root in PowerShell, with Python 3.12 and Node.js 22 installed:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python -m infrastructure.app
python -m scripts.stack deploy --execute
python -m scripts.stack outputs
python -m scripts.stack seed-config
```

CDK synthesizes a single CloudFormation template. The deploy script validates it and prints the change set. The inline placeholder and the stack-owned app artifact bucket avoid a project-wide CDK bootstrap. Stack outputs contain the deploy-specific bindings.

## Integrate the demo

The [demo handoff](demo_store/README.md) supplies the Python API and Vite source. Package the backend using the repo script, which adds the gateway request ID to its existing telemetry through the Lambda entrypoint.

```powershell
python -m scripts.package_demo
python -m scripts.stack deploy --execute --artifact-zip .local/demo-store.zip --handler demo_gateway.handler --host-storefront true

$stack = python -m scripts.stack outputs | ConvertFrom-Json
$env:AWS_PROFILE = 'winterhack'
$env:AWS_REGION = 'ap-southeast-2'
$env:STORAGE_BACKEND = 'dynamodb'
$env:WORKLOAD_ID = $stack.WorkloadId
$env:APP_TABLE_NAME = $stack.AppTableName
$env:APP_CONFIG_TABLE_NAME = $stack.ConfigTableName
Push-Location demo_store/backend
python -m app.cli seed
Pop-Location

$env:VITE_API_BASE_URL = $stack.BaseUrl.TrimEnd('/')
Push-Location demo_store/frontend
if (Test-Path package-lock.json) { npm ci } else { npm install }
npm run build -- --outDir ../../.local/storefront-dist --emptyOutDir
Pop-Location
python -m scripts.publish_storefront
```

Use `StorefrontUrl` from stack outputs. The hosted branch and `http://localhost:5173` are permitted origins. The application reads the workload config through its Lambda role. Versioned config changes use the AWS-credentialed operator scripts.

## Deploy the operator backend

Install `uv` to resolve the Lambda dependencies for Linux. Package the operator runtime and the demo gateway cache probe, then review and execute the stack change set.

```powershell
python -m infrastructure.app
python -m scripts.package_operator
python -m scripts.package_demo
python -m scripts.stack deploy --operator-zip .local/operator.zip --artifact-zip .local/demo-store.zip --handler demo_gateway.handler --live-apply false
python -m scripts.stack execute-plan --change-set <reviewed-change-set-arn>
python -m scripts.operator_smoke
```

The watcher collects completed telemetry windows and calls Nova Micro only for eligible anomalies. A separate Step Functions responder handles recorded operator decisions, post-change verification and cleanup. The default deployment leaves live applies disabled. See the [operator runbook](docs/OPERATOR_RUNBOOK.md) for the demonstration, resource usage and restoration procedure.

## Run a smoke check and collect evidence

```powershell
python -m simulator.run normal --live --requests 12 --rps 2
python -m simulator.run flash --live --requests 20 --rps 4
python -m simulator.run slow --live --requests 6 --rps 2 --fault-ms 350
python -m simulator.run flood --seed 42 --requests 40
python -m simulator.run scrape --seed 42 --requests 40
python -m simulator.run mixed --seed 42 --requests 40
python -m scripts.telemetry --minutes 5 --lag-seconds 120 --persist
```

Live mode derives its HTTPS target from the owned stack. Normal and flash use read requests. The slow smoke temporarily changes the demo’s catalog delay with a conditional update and restores the previous config. For interrupted smoke runs, inspect `python -m scripts.stack get-config` and use `set-config --version <current-version> --fault-delay-ms 0 --degraded-mode false` if needed. Flood, scrape, and mixed are offline telemetry fixtures. The simulator stores results and evaluator truth in separate files under `.local/simulations/`.

The collector reads complete UTC minutes. Use `--end` to requery a fixed UTC minute boundary after CloudWatch delivery has caught up. It reports application and WAF counters, join coverage, and nearest-rank p95. WAF `ALLOW` observations contribute to edge counters. Application requests and unmatched WAF terminations contribute to the observed request total. With `--persist`, aggregates expire after two hours and samples after 30 minutes. Expiry is stored explicitly and DynamoDB TTL removes expired items asynchronously. CloudWatch log retention is one day.

## Tear down the owned stack

```powershell
python -m scripts.stack destroy --confirm FrostwatchPhase1
```

This empties the owned artifact prefixes and deletes the stack, including the operator journal, user pool, demo data, telemetry, log groups, associated regional WAF resources, and storefront when enabled.
