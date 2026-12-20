# Frostwatch

**AI-assisted security and reliability operations for AWS workloads.**

Frostwatch monitors application and WAF telemetry, detects abnormal behavior, investigates incidents with Amazon Bedrock, and recommends scoped, reversible mitigations. Operators retain control of actions through explicit approval and policy enforcement.

Built for Winter Hacks 2026, Frostwatch protects Frosty Finds, a synthetic e-commerce workload with browsing, authentication, cart and simulated checkout flows.

## Live demonstration

- [Operator dashboard](https://operator.dp6cq0pkeuztf.amplifyapp.com/)
- [Traffic simulator](https://operator.dp6cq0pkeuztf.amplifyapp.com/simulator/)
- [Frosty Finds storefront](https://demo.d3j5miak3mnth6.amplifyapp.com/)

The dashboard and simulator use authenticated operator access. The simulator generates bounded traffic against the demo workload, including normal shopping, genuine surges, bot floods, catalog scraping, login abuse and mixed incidents.

## How it works

```mermaid
flowchart LR
    Traffic[Demo traffic] --> WAF[AWS WAF]
    WAF --> App[Store API / Lambda]
    WAF --> Logs[CloudWatch Logs]
    App --> Logs
    Logs --> Watcher[Watcher]
    Watcher --> Analyst[Bedrock Analyst]
    Analyst --> Sandbox[Mitigation sandbox]
    Sandbox --> Policy[Cedar policy]
    Policy --> Operator[Human approval]
    Operator --> Response[Step Functions responder]
    Response --> WAF
    Response --> App
    Response --> Verify[Recovery verification and rollback]
    Watcher --> Journal[(DynamoDB)]
    Analyst --> Journal
    Response --> Journal
    Journal --> Dashboard[Operator dashboard]
```

- **Telemetry:** Application and edge events, request counts, latency, errors and route-level behavior. Provisional previews expose recent arrivals while settled windows support investigation.
- **Watcher:** Scheduled anomaly detection against healthy observations, with baseline adaptation and incident deduplication.
- **Analyst:** Amazon Nova Micro investigations with bounded evidence retrieval and typed mitigation candidates.
- **Sandbox and policy:** Replay estimates assess effectiveness and potential collateral impact. Cedar enforces scoped, reversible actions and evidence requirements.
- **Response:** An authenticated operator approves an eligible action. The responder validates the approval, applies the change, verifies recovery and restores the target at expiry.

## Verified demonstration results

A controlled catalog dependency delay on the deployed workload was mitigated using catalog-only cached reads. Application p95 latency fell from **417.736 ms to 102.355 ms (75.5%)**. Recovery included 13 cached reads, three successful shopper probes and zero server errors. Automatic rollback was verified. See the [live demonstration report](docs/LIVE_DEMONSTRATION.md).

A later live Bot Flood was detected with 229 requests and 138 failed logins in a displayed 60-second window. The incident was classified as high severity with an Observe Only recommendation. Approval eligibility depends on safety evidence, including sufficient legitimate traffic coverage.

## Repository structure

| Directory | Responsibility |
|---|---|
| `frostwatch/` | Telemetry processing, detection, investigation, mitigation planning, policy and recovery |
| `infrastructure/` | AWS CDK stack, Lambda integration, WAF and datastore adapters |
| `dashboard/` | React/TypeScript operator console and traffic simulator |
| `demo_store/` | Synthetic storefront and Python API |
| `simulator/` | Bounded live traffic and synthetic fixtures |
| `config/` | Workload registration |
| `scripts/` | Packaging, deployment and local operational commands |
| `docs/` | Architecture, contracts, deployment and demonstration evidence |

## Run locally

Requirements are Python 3.12 and Node.js 22. From the repository root in PowerShell:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt -r demo_store/backend/requirements.txt
.\.venv\Scripts\python.exe -m scripts.investigate evaluate
npm --prefix dashboard ci
npm --prefix dashboard run dev
```

Open the dashboard at [http://localhost:5174](http://localhost:5174). The local dashboard includes synthetic incident and telemetry fixtures and does not require AWS credentials.

For the full local storefront setup, see [demo store instructions](demo_store/README.md).

## Technical documentation

- [Project specification](docs/PROJECT_SPEC.md)
- [Telemetry API contract](docs/TELEMETRY_API_CONTRACT.md)
- [Incident contract](docs/INCIDENT_CONTRACT.md)
- [Traffic simulator API](docs/SIMULATOR_API.md)
- [Hosted deployment](docs/BROWSER_DEPLOYMENT.md)
- [Operator runbook](docs/OPERATOR_RUNBOOK.md)
- [Implementation status and verification history](docs/STATUS.md)

The AWS deployment uses a single regional stack in Sydney, with API Gateway, Lambda, WAF, CloudWatch, DynamoDB, Bedrock, Verified Permissions, Step Functions, Cognito and Amplify Hosting.
