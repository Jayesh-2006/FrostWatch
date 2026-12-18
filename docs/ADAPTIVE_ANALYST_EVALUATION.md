# Controlled Nova Micro adaptive Analyst evaluation

18 December 2026. The original smoke comparison and subsequent adaptive-only run used local synthetic telemetry and the existing Sydney Bedrock model. No workload operations occurred.

**Latest result** — The [submission refinement](#submission-refinement-regression) yielded one partially valid model finding and no fully correct model diagnoses. These are development regressions. The fixture suite name `held_out` no longer implies independent evaluation.

## Original smoke preflight

- The existing `winterhack` profile authenticated in `ap-southeast-2` to the project with identity ending in 5857. The Free plan was `ACTIVE`, with USD 138.030249 available credits at preflight.
- Read-only inspection of the tagged owned stack returned `UPDATE_COMPLETE`, `EnableLiveApply=false` and `EnableScheduledBedrock=true`. The stack and scheduled model allowance were unchanged.
- `GetFoundationModelAvailability` reported Nova Micro as available in the Region, authorized, entitled and covered by an available agreement. `amazon.nova-micro-v1:0` was the only model invoked.
- The AWS Toolkit connection failed its protocol handshake. The existing authenticated local audit Python environment provided boto3, CRT and Strands. The sandbox network initially prevented the STS lookup; the authorized network execution succeeded. No credentials were exported or saved to the artifacts.
- Fixed investigations permit two model attempts and 1,100 output tokens per turn. Adaptive investigations permit four attempts, up to six tools, 1,500 output tokens per turn, 12,000 evidence characters total, a 42-second investigation deadline, and an 8,000 projected input-token ceiling when supplied by the SDK. Both disable SDK retries and prevent unreserved transport requests. The maximum initial comparison was therefore 12 attempts across two investigated scenarios. The diagnostic runner restricted remaining attempts to the unused portion of that cap.

## Smoke comparison

Command (using the existing audit environment's interpreter):

```powershell
& .local/audit/.venv/Scripts/python.exe -m scripts.investigate compare-strategies --bedrock --model micro --fixture-suite held_out --scenario flood --scenario mixed
```

Both fixtures triggered the Watcher (`anomaly`) for all three strategies. Identical synthetic observations and planner/sandbox safeguards were used within each scenario. Ground truth was held outside the model context. The held-out mixed case contains a login flood and catalog scraping, not a demand surge.

| Case | Rules-only | Fixed Analyst | Adaptive Analyst |
|---|---|---|---|
| Flood | Bot flood (threshold assessment) | Bot flood via rules fallback; unsupported dependency slowdown | Bot flood via rules fallback; no valid hypotheses |
| Mixed | Mixed (flood and scraping threshold assessments) | Mixed, validated model finding supporting flood and scraping | Mixed via rules fallback; invalid finding submission |

| Metric (initial comparison) | Rules | Fixed | Adaptive |
|---|---:|---:|---:|
| Correct final primary classification | 2/2 | 2/2 | 2/2 |
| Correct final mixed mechanisms | 1/1 | 1/1 | 1/1 |
| Valid model-supported correct diagnosis | N/A | 1/2 | 0/2 |
| Valid model finding completion | N/A | 1/2 | 0/2 |
| Rules fallback from model | N/A | 1/2 | 2/2 |
| Successful evidence reads | 0 | 2 | 8 |
| Finding submissions recorded | N/A | 2 | 1 |
| Model attempts (including unsuccessful findings) | 0 | 4 | 4 |
| Input tokens | 0 | 5,185 | 12,522 |
| Output tokens | 0 | 965 | 1,942 |
| Mean model investigation elapsed | N/A | 5,906 ms | 5,211 ms |
| Cases with non-observe drafts | 0/2 | 1/2 | 0/2 |
| False mechanism-specific drafts | 0 | 0 | 0 |
| Cases with an eligible sandbox-supported change | 0/2 | 0/2 | 0/2 |

Rules hypotheses are tentative threshold assessments. The correct final classification count includes fallback and should not be interpreted as model accuracy. Mixed recognition is based on the two named mechanisms, regardless of whether the final assessment is tentative or model-supported. No abstention-expected case was run, so appropriate abstention is unmeasured. The fixed flood finding was rejected for one unsupported slowdown hypothesis. Adaptive rejected both original findings; detailed per-hypothesis rejection reasons were unavailable for those original responses. Rule-only elapsed time is not instrumented.

### Initial model usage by scenario

| Case | Strategy | Attempts | Input | Output | Wall ms | Evidence reads | Recorded submissions |
|---|---|---:|---:|---:|---:|---:|---:|
| Flood | Fixed | 2 | 2,590 | 453 | 9,031 | 1 | 1 |
| Flood | Adaptive | 2 | 6,257 | 959 | 5,953 | 4 | 1 |
| Mixed | Fixed | 2 | 2,595 | 512 | 2,781 | 1 | 1 |
| Mixed | Adaptive | 2 | 6,265 | 983 | 4,469 | 4 | 0 |
| Total | | 8 | 17,707 | 2,907 | 22,234 | 10 | 3 |

Fixed mixed produced three login and three catalog rate-limit alternatives. All six sandbox results were `insufficient_evidence` because synthetic identity cannot clear a source-IP rule. These are mitigation drafts, and any replay estimates remain local synthetic estimates. No action was selected or enforced. No recovery was measured. The rules mitigation eligibility is intentionally conservative, so draft availability is not evidence of diagnostic intelligence.

## Bounded diagnostic replay

The remaining four smoke attempts were used once each for adaptive mixed and flood, with the original observations, model settings and prompts. Both reproduced the respective fallback. The raw parsed Converse outputs and evaluation results are retained locally. The captured responses contained no service error; the failure was in structured output compliance.

- Mixed: Micro selected `traffic_history`, login and catalog `route_behavior`, and `dependency_health` together, then attempted `submit_finding`. It verbally identified both mechanisms, citing 33 failed logins versus 2, catalog requests 48 versus 16, catalog top-client share 0.417 versus 0.125 and rapid repeats 32 versus 0. It omitted the required `limitations` array from all four hypotheses, so the tool schema rejected submission. It also used history qualifiers on login/catalog measurements, which the validator prohibits. The scraping claim omitted its required concentration or repetition measurement from the structured submission.
- Flood: Micro used the same four retrievals and then submitted two hypotheses. It verbally described 49 failed logins among 57 login requests, versus 2 failures among 10 baseline requests, concentrated login activity, stable catalog volume and dependency health. Its flood measurement added `series` and `minute_start` to login evidence, producing `invalid_history_reference`. The genuine-surge hypothesis also conflated a specific history point with a baseline comparison, producing `incorrect_or_unretrieved_measurement`. Neither was retained. The tentative surge claim was not a supported false positive.
- SDK schema inspection confirmed that `limitations` is required while the two history fields are optional. Direct offline validation of the captured submissions reproduced the rejection reasons. The evidence retrieval, transport guard, finding gate and fallback paths behaved as implemented. There was no demonstrated engine defect to fix by relaxing validation, and no prompt was modified during the comparison.
- Retrieved repetition, client breadth and dependency observations were relevant, and appeared in Micro's textual reasoning. They did not improve the accepted diagnosis. Both cases requested the same bundle of four tools, and neither completed in one turn. Their selected evidence did not include WAF observations. The adaptive workflow used roughly 2.42 times the fixed input tokens and 2.01 times the output tokens over the initial two cases, with the same number of calls.

| Diagnostic case | Attempts | Input | Output | Wall ms | Finding |
|---|---:|---:|---:|---:|---|
| Mixed | 2 | 6,265 | 983 | 6,328 | Invalid finding submission |
| Flood | 2 | 6,257 | 959 | 7,578 | No valid hypotheses |
| Total | 4 | 12,522 | 1,942 | 13,906 | Both fallback |

Across the initial comparison and diagnostic replay, **12 attempted Converse calls, 30,229 input tokens, 4,849 output tokens, and 36.140 seconds of summed model investigation wall time** were recorded. Four adaptive investigations retrieved 16 evidence views and recorded two submissions; none produced a validated finding. Bedrock was operational, but the live adaptive Analyst did not pass the end-to-end smoke gate.

## Expanded evaluation disposition

The expanded eight-case comparison is conditional on an operationally successful smoke. It was withheld after the repeated adaptive submission failures and exhaustion of the 12-call smoke allowance. Zero additional calls were used from the 48-call expanded allowance, and no expanded fixtures, scores or diagnostics are claimed. Neither smoke case was detection-gated. Detection performance on incomplete telemetry, ambiguous causes, genuine demand, distributed scraping and dependency failures remains unmeasured in this evaluation.

## Original assessment

The adaptive Analyst demonstrated successful live evidence retrieval, bounded usage and safe fallback. It did not demonstrate meaningful incremental diagnostic value over rules or the fixed Analyst on these two cases. There was no evidence of early termination with a valid simple diagnosis. The fixed Analyst had one valid mixed finding, while both final strategies depended on deterministic Watcher fallback for at least one case. The sample is too small to rank model accuracy generally or evaluate abstention, mixed demand, incomplete capture, contradictory evidence or real mitigation outcomes.

## Submission refinement regression

### What failed in the saved submissions

Local replay used the two parsed diagnostic submissions and each original delivered evidence projection. The original SDK and Python checks failed at different layers. Both calls reached Bedrock successfully in each diagnostic investigation.

| Case | First failure | Additional checks in isolation |
|---|---|---|
| Flood | The SDK accepted the input. Python rejected login claims carrying traffic history fields (`invalid_history_reference`). | The tentative surge compared a specific minute against a non-null baseline (`incorrect_or_unretrieved_measurement`). Neither hypothesis survived. The aggregate values themselves matched the ledger. The catalog conflict had no contrary catalog measurement. |
| Mixed | The SDK rejected the tool input because all four hypotheses omitted required `limitations` lists (`invalid_finding_submission`). | Supplying empty lists offline revealed invalid history fields on login and both catalog claims, plus the same minute/baseline error on traffic. Removing those qualifiers for diagnosis exposed `missing_repetition_measurement` for scraping and `missing_conflicting_measurements` for slowdown and demand. The login comparison then passed. |

The old shape mixed aggregate comparisons with optional single-minute fields. The missing scraping comparison was a grounding gap in the submission even though the tool had delivered the underlying evidence. The saved mixed slowdown assessment was *contradicted*. The later claim that latency increased came from the new run. No offline edits to diagnostic inputs count as model successes.

### Change and local checks

The model now produces four top-level fields and up to five fields per hypothesis. Python resolves L1 (failed logins), C1 (catalog volume and repetition or concentration), D1 (catalog dependency p95 and sample counts) and T1 (demand and breadth) from the delivered comparison map. It checks direction and coverage, attaches exact measurements and limitations, and derives incident references, severity and primary diagnosis. History remains available for reasoning. An existing ID by itself cannot establish support. See the [incident contract](INCIDENT_CONTRACT.md).

- Reconstructed both observations using the original end times, seed 81391 and journey fixtures. Watcher blocks, signals, coverage and merged evidence from the original queries matched the saved projections after excluding the new ID map. Replaying the old envelopes through the new SDK path rejected both as `invalid_submission_batch`. Separate simplified mocks on those observations accepted flood and both mixed mechanisms. The mocks supplied valid citations and omitted unsupported conflicts.
- `python -m scripts.check_analyst` passed with stubbed Converse responses, including invented, wrong-scope and overlapping IDs, unsupported directions, duplicate explanations, missing comparisons, incomplete collection, independent rejection, low confidence, explicit abstention, attempt guards and fixed/rules strategy dispatch. A separate replay withheld a comparison absent from the delivered map.
- `python -m scripts.check_engine` passed the local replay, scope, ranking, Watcher, cache and Cedar checks. On complete joined fixture evidence the new valid flood mock produced identical sandbox results and selection to the prior mock, with approval still required. Abstention and an invalid citation produced no selection there. No approval or rollback code changed. These checks involved no live enforcement or recovery.

### Adaptive-only Nova Micro results

The owned Sydney stack reported `UPDATE_COMPLETE` with `EnableLiveApply=false`. The Free plan was active. One investigation per case used `amazon.nova-micro-v1:0` at temperature zero, with existing investigation limits and SDK retries disabled. The comparison used stored rules and fixed results. No retries, prompt revisions between cases, other models or additional fixtures were used.

| Case | Calls | Input tokens | Output tokens | Service ms | Investigation ms | Reads | Submissions | Validated outcome |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Flood | 2 | 5,184 | 108 | 1,127 | 5,625 | 3 | 0 | Rules fallback, bot flood |
| Mixed | 4 | 12,564 | 717 | 3,351 | 6,375 | 5 | 1 | Partial model finding, bot flood only |
| Total | 6 | 17,748 | 825 | 4,478 | 12,000 | 8 | 1 | Zero complete model diagnoses |

Service latency sums the response `latencyMs` values. Investigation wall time includes the SDK and tool loop. All six model attempts matched six transport attempts, including the filtered turn. The two remaining calls were unused.

**Flood.** The first turn requested traffic history and both routes together, exposing 49 failed logins versus 2 and unchanged catalog volume (16 versus 16). The second returned `content_filtered` with zero output tokens. No finding reached schema or evidence validation. The agent recorded `incomplete_bedrock_investigation`. The trace does not identify the filtering trigger. Rules returned a tentative bot flood and only observe.

**Mixed.** The model requested traffic history, then both routes, then dependency health and WAF observations. The WAF view correctly indicated unavailable fixture data. The fourth turn submitted one structurally valid finding at confidence 0.7.

| Hypothesis | Submitted assessment | Validation |
|---|---|---|
| Bot flood | Supported, L1 | Accepted. Failed logins rose from 2 to 33. |
| Scraping | Possible, C1 with L1 as conflict | `unsupported_conflict`. Login failures do not contradict concurrent scraping. Catalog requests rose from 16 to 48, top-client share from 0.125 to 0.417 and rapid repeats from 0 to 32. Python did not promote a tentative assessment. |
| Slow database | Possible, D1 | `unsupported_dependency_slowdown`. The reason claimed increased latency. Catalog p95 fell from 29.6 to 25.5 ms, with 16 baseline and 48 current samples. |
| Genuine surge | Possible, empty support | `missing_supported_hypothesis_evidence`. No T1 citation. Client breadth rose from 8 to 12, short of doubling. |

Only three login rate drafts were produced. The sandbox returned `insufficient_evidence` on each because synthetic identity cannot authorize source-IP enforcement. Both cases ended `OBSERVED` with no selected action.

### Comparison and recommendation

| Metric over the same two cases | Saved rules | Saved fixed | Saved adaptive smoke | Refined adaptive |
|---|---:|---:|---:|---:|
| Fully correct model diagnoses | N/A | 1 | 0 | 0 |
| Findings with at least one supported model mechanism | N/A | 1 | 0 | 1 |
| Rules fallbacks | N/A | 1 | 2 | 1 |
| Correct final primary including fallback | 2 | 2 | 2 | 1 |
| Attempts | 0 | 4 | 4 | 6 |
| Eligible changes | 0 | 0 | 0 | 0 |

The refinement removed the original measurement-copying and required-list failure modes. **End-to-end reliability remains unresolved.** Mixed passed structural validation but missed scraping, and filtering prevented evaluating flood submission quality. Output token totals are affected by the empty filtered response. Additional retrieval turns increased input usage. These two reused cases cannot establish general accuracy or rank models.

A separately authorized Nova Lite comparison is worthwhile if regional access is still available. Keep the same contract, validator, fixtures and budgets, and score filtered responses separately from grounding errors. Prior project records show successful regional Lite inference. This run did not check Lite access, invoke it, change the default, expand the benchmark or consume any scheduled allowance.

## Reproducibility

Local artifacts (gitignored): `.local/adaptive-smoke.jsonl` (all six original results), `.local/adaptive-smoke-diagnostic.py` (bounded diagnostic harness), `.local/adaptive-smoke-diagnostic.jsonl` (four parsed Converse responses and two results). They contain synthetic aggregate evidence, model outputs and usage. The diagnostic command is historical documentation only; another run would consume model calls. The fixture suite is generated with seed 81391 by `scripts.investigate.fixture_window` and `simulator.refinement.journey_fixture`; the recorded observation boundary enables equivalent fixture reconstruction. The current fixed and adaptive prompts are in `frostwatch/analyst.py` and `frostwatch/bedrock_analyst.py`. The adaptive prompt has changed since the original smoke.

The adaptive-only runner and sanitized response and incident records are `.local/adaptive-refined.py` and `.local/adaptive-refined.jsonl`. The runner checks fixture equality before inference and opens a new file exclusively to protect the recorded results. The diagnostic records retain tool arguments, usage, service latency and stop reasons. No new run is needed to inspect these files.
