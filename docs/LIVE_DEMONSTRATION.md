# Frostwatch live slow-dependency demonstration

18 December 2026, Sydney (`ap-southeast-2`). One controlled demonstration on the owned Frosty Finds workload. This report contains aggregate measurements and lifecycle timestamps rather than request records, credentials, resource identifiers or operator identities.

## Measured result

| CloudWatch application measurement | Before mitigation | After mitigation |
|---|---:|---:|
| UTC observation minute | 15:08–15:09 | 15:15–15:16 |
| Catalog p95 latency | 417.736 ms | 102.355 ms |
| Catalog requests | 10 | 13 |
| Cached reads | 0 | 13 |
| Total application requests | 12 | 15 |
| Application 5xx | 0 | 0 |
| Successful shopper probes | — | 3/3 |

The application catalog p95 decreased by **315.381 ms (75.5%)** while the injected 350 ms dependency delay remained active. Both measurement windows were complete and bound to the registered workload. The after window included ten controlled catalog reads and three responder canaries.

## Incident lifecycle

| UTC time | Observed event |
|---|---|
| 15:03–15:08 | Five consecutive healthy baseline minutes, 60 HTTP 200 responses |
| 15:07:11 | Owned cache probe confirmed a fresh snapshot, age 1.427 seconds |
| 15:08:05 | Conditional config update enabled 350 ms delay, version 6 |
| 15:10:44 | Fixed Nova Micro diagnosis `slow_database`, confidence 0.80, two model calls; Cedar allowed precise catalog cache action for human approval |
| 15:12:23 | Human approval of the exact validated digest recorded using the local AWS session |
| 15:13:35 | Responder applied catalog-only cached reads with a 300-second TTL |
| 15:17:04 | Verified recovery and recorded `RESOLVED` |
| 15:18:47 | Automatic TTL rollback started |
| 15:19:47 | Second reconciliation confirmed restoration, `ROLLED_BACK`, `rollback_verified=true` |
| 15:20:02 | Worker live-apply gates disabled |
| 15:20:05 | Fault delay reset to zero, degraded mode off, configuration version 9 |
| 15:20:08 | Final health and catalog checks both HTTP 200 |

The public operator function remained apply-disabled throughout the demonstration. The local loopback service used the existing AWS session and the exact proposal decision path. The final read-only inspection confirmed all three Lambda gates disabled, no active mitigation, and the restored storefront configuration.

## Scope and limitations

The fault was simulated dependency latency on the owned demo storefront. Recovery reflects a measured catalog-only cache mitigation for this single incident; live rate-limit outcomes, real database outages and general model accuracy remain unverified. The adaptive Analyst was not used in this run. The reviewed package was deployed by explicitly authorized direct Lambda updates after CloudFormation failed with delegated-token errors; its stack definition requires reconciliation. See [STATUS.md](STATUS.md).
