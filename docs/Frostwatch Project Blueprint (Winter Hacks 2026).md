# Frostwatch: The Night-Shift Engineer for Small Shops

*Winter Hacks 2026 · Bharat Builds Tour × AWS Builder Center · Project blueprint · Solo build · Dec 17–20, 2026 (all times IST)*

## 1. The pitch in one breath

Frostwatch is an AI on-call crew for small online shops. During the Christmas sale rush it watches the store’s traffic, tells the owner in plain English what is going wrong (an attack, a genuine surge, or an internal failure), **tests a proposed fix on recent traffic before touching the live store**, applies it on AWS only after the owner taps Approve, then verifies recovery and rolls the fix back if it made things worse.

## 2. Problem statement

**Context.** Small online retailers earn a large share of their yearly revenue in a handful of festive sale windows. Those same windows attract sudden traffic surges, bots (credential stuffing, price and stock scraping) and slow or failing dependencies.

**Problem.** A solo shop owner has no security or DevOps staff. Cloud tools such as AWS WAF, CloudWatch and Shield offer strong signals and controls, but reading them and configuring rules safely takes expertise. Two things go wrong on the busiest night: nobody notices in time and the store goes down, or a hasty fix blocks real customers (a viral surge mistaken for an attack), which costs just as much.

**Gap.** Today’s tools detect, but they do not explain the situation to a non-expert, prove that a fix is safe, or act with the owner’s consent. Fully autonomous remediation is not the answer either, because one wrong action can take the shop offline.

**Problem statement.** *How might we give a non-technical shop owner a trustworthy on-call engineer that tells attacks, genuine demand and internal failures apart, explains the situation in plain language, proves a fix is safe before applying it, and acts only with the owner’s approval, with verification and automatic rollback?*

**What success looks like in the demo**

- Anomaly to written proposal in under a minute.
- A sandbox report showing malicious requests blocked versus genuine shoppers affected.
- Zero genuine shoppers blocked in the flash-sale scenario.
- Recovery verified by metrics, and a rollback shown working.

## 3. Who it is for, and the winter angle

**Persona (illustrative).** Meera runs an online store for woollens and gifts on her own. Her biggest night of the year is the Christmas sale. At 11 PM a reel goes viral, traffic jumps, and bots start hammering the login page and scraping prices. She is packing orders and has no idea what a WAF is.

**Winter framing.** Sale night is the shop’s blizzard. The dashboard shows a snow-level scale: **Clear → Flurry → Snowstorm → Whiteout**. Mitigations are “snowplows” that clear the road for real shoppers. Frostwatch keeps small businesses online and trusted through the festive season’s busiest night.

## 4. Why this can win

1. **Tested before applied.** Every proposed fix is run against recent traffic first, and the owner sees its estimated effect and collateral damage.
2. **Knows a crowd from a crowbar.** A genuine flash-sale surge and a bot flood both look like “traffic spike”. Frostwatch classifies them and leaves real shoppers alone.
3. **Safe by design.** Cedar policies define what the agent may do alone, what needs approval and what is forbidden. Add rollback, least-privilege IAM, an audit trail and a kill switch.
4. **Speaks owner.** Plain-English explanations and one-tap decisions instead of dashboards full of graphs.
5. **Remembers.** Recurring incidents are recognised and handled faster using what worked before.

*Honest positioning:* Frostwatch does not replace AWS WAF or CloudWatch. It is the judgment-and-safety layer on top of real AWS controls, built for people who are not security engineers. Say this in the video.

## 5. Scope

**In scope (MVP)**

- A small demo store (“Frosty Finds”) running on AWS, plus a traffic simulator.
- Three incident types: bot flood (login abuse and scraping), genuine flash-sale surge, slow dependency.
- Classification, plain-English analysis and a mitigation proposal.
- Policy gate, sandbox validation, and human approval on a web dashboard.
- Real mitigations on AWS (WAF rules, capacity and degraded-mode switches).
- Verification, automatic rollback and an incident report. Incident memory if time allows.

**Out of scope (call it future work):** multi-cloud, multi-tenant onboarding, WhatsApp or push approvals. Intrusion detection, honeypots, a dependency graph and predictive failure detection are planned as small-scale Phase 2 modules (section 20).

## 6. Architecture

```
Shoppers / Simulator -> API Gateway (REST) [AWS WAF web ACL] -> Lambda shop API -> DynamoDB
                              |                                      |
                     WAF logs + metrics                  request counters + samples
                              \_____________________  ______________/
                                                    v
                         Watcher (Lambda, every minute) -> anomaly?
                                                    v
                          Step Functions: incident workflow
  Analyze (Strands agent + Bedrock) -> Plan -> Policy gate (Cedar) -> Sandbox validate
     -> WAIT for owner approval -> Apply (Responder) -> Verify -> Close or Roll back -> Report
                                                    ^
                  Dashboard (Amplify + Cognito) <-> API Gateway/Lambda <-> DynamoDB
```

| Component | Job | AWS |
| --- | --- | --- |
| Demo store | Tiny storefront: browse, cart, checkout, login | Amplify Hosting, API Gateway REST, Lambda, DynamoDB |
| Telemetry | Per-minute counters per IP and path, plus a capped sample of recent requests | Lambda middleware, DynamoDB (TTL), WAF logs to CloudWatch Logs |
| Watcher | Compares live traffic with a rolling baseline and raises incidents | Lambda + EventBridge (every minute, sampling every \~10 s inside) |
| Analyst | Classifies the incident and explains it in plain English | Strands Agents + Amazon Bedrock |
| Planner | Proposes mitigations from a fixed catalogue | Strands agent, structured JSON output |
| Policy gate | Decides auto-apply, needs approval, or forbidden | Cedar (cedarpy inside Lambda) |
| Validator | Replays the recent request sample against the proposed rule | Lambda (pure Python rule evaluator) |
| Orchestrator | Runs the workflow and pauses for the owner | Step Functions (waitForTaskToken) |
| Responder | Applies and reverts mitigations | Lambda with least-privilege role, WAFv2 API, feature flags |
| Verifier | Rechecks metrics after the fix, triggers rollback | Lambda + CloudWatch metrics |
| Memory and reports | Stores incidents, signatures and summaries | DynamoDB, Bedrock for the written report |
| Dashboard | Live view, approvals, timeline, kill switch | React + Vite on Amplify Hosting, Cognito login |

## 7. Incident lifecycle (step by step)

1. **Detect.** The Watcher compares the last few minutes with a rolling baseline (requests per minute, error rate, p95 latency) and opens an incident when something deviates.
2. **Classify.** Feature extraction scores the incident as bot flood, scraping, genuine surge, or dependency failure, with a confidence value.
3. **Explain.** The Analyst writes a short plain-English summary with evidence the owner can check.
4. **Plan.** The Planner picks one or two mitigations from the catalogue and fills in parameters (path, limit, IPs).
5. **Gate.** Cedar evaluates each action: auto-apply, needs approval, or forbidden.
6. **Sandbox.** The Validator runs the proposed rule over recent sampled requests and reports blocked malicious share versus affected genuine share.
7. **Ask.** The workflow pauses. The dashboard shows the proposal, evidence and sandbox result with Approve and Reject.
8. **Apply.** On approval, the Responder applies the change on AWS and stores the exact rollback values.
9. **Verify.** After a wait (WAF changes and metrics lag), the Verifier checks whether error rate, latency and bot share recovered and genuine conversion held.
10. **Close or roll back.** Success closes the incident. If things are worse, the change is reverted automatically and the owner is told.
11. **Remember and report.** The incident signature and outcome are stored, and a short report is generated.

## 8. Agent design (the AI part)

- **Deterministic first, LLM for judgment.** The Watcher and feature extraction are plain code. Features include requests per minute versus baseline, share of traffic from top IPs, path mix, login failure ratio, cart and checkout conversion, regularity of request intervals, user-agent diversity, error rate and p95 latency.
- **Classification.** Rule scores give a first label. The Analyst reviews the features and returns JSON with type, confidence, evidence, summary and mitigation ids from the catalogue. If the output is invalid, fall back to rules only.
- **The LLM proposes, it never executes.** Only the Responder calls AWS APIs, and only after the policy gate and approval.
- **Prompt-injection defence.** Attacker-controlled strings (user agents, paths, headers) never reach the model raw. Pass numeric features and short sanitised tokens only. Mention this in the video as a deliberate security choice.
- **Roles.** Watcher, Analyst, Planner, Responder (with Verifier). Step Functions orchestrates them rather than the agents chatting freely, which keeps the system predictable and demoable.

## 9. Mitigation catalogue (real actions)

| Scenario | Signals | Action on AWS | Rollback | Autonomy |
| --- | --- | --- | --- | --- |
| Bot flood on login | Few IPs, very high share of /login, high failure ratio, no cart activity | WAF rate-based rule scoped to /login, plus IP set block for worst offenders | Remove the rule, empty the IP set entries | Needs approval |
| Scraping | Sequential product-page hits, no cart, uniform intervals | WAF rate limit on product paths, plus IP set block | Same | Needs approval |
| Genuine flash-sale surge | Many distinct IPs, normal path mix, conversion near baseline | Raise API stage throttle and Lambda reserved concurrency, switch on degraded mode (cached catalogue, reviews and recommendations off) | Restore saved values and flags | Auto-apply (reversible, blocks no one) |
| Slow database or dependency | Latency and 5xx up while request volume is flat | Circuit breaker: serve cached stock info and a “limited availability” fallback | Flag off | Auto-apply |
| Recurring incident | Matches a stored signature | Propose the previously successful mitigation | n/a | Follows the tier above |

Implementation note: WAF edits are read-modify-write. UpdateWebACL and UpdateIPSet need a lock token, and UpdateWebACL replaces the whole rule list, so always fetch the current ACL, change it, and write it back.

## 10. Safety policy with Cedar (illustrative, adapt to your schema)

```
// Reversible, narrow, low collateral: the agent may apply on its own
permit (principal == Agent::"responder", action == Action::"AutoApply", resource)
when { resource.reversible == true
    && ["catalog", "capacity"].contains(resource.scope)
    && context.legitImpactPct < 1 };

// Reversible with small impact: ask the owner first
permit (principal == Agent::"responder", action == Action::"RequestApproval", resource)
when { resource.reversible == true && context.legitImpactPct < 3 };

// Never, even with approval
forbid (principal, action, resource)
when { resource.scope == "checkout"
    || resource.destructive == true
    || context.legitImpactPct >= 3 };
```

**Other guardrails:** sandbox first, human approval for anything that blocks traffic, least-privilege IAM for the Responder (only the specific web ACL, IP set and flags), one active mitigation per scope with a cooldown, a full audit trail, and a dashboard kill switch that pauses all agents.

## 11. Tech stack

| Layer | Choice | Why |
| --- | --- | --- |
| Backend language | Python for all Lambdas | Strands Agents and Cedar bindings are Python-first |
| Dashboard | React + Vite + Tailwind + Recharts | Fast to vibe code, good live charts |
| Infrastructure as code | AWS CDK (Python) or SAM | One deploy command, easy to tear down |
| AI | Strands Agents SDK + Amazon Bedrock | AWS open-source agent framework, one less thing to host |
| Security controls | AWS WAFv2, Cognito, IAM, Cedar | Real controls, real policy |
| Workflow | Step Functions | Built-in pause for human approval |
| Data | DynamoDB on-demand with TTL | Cheap, no servers |
| Observability | CloudWatch metrics and logs | Native signals for the Watcher |
| Hosting | Amplify Hosting | On the organisers’ list, simple |
| Load simulator | Python asyncio + httpx (or Locust) | Scripted normal, surge and attack traffic |

**Cost note.** WAF (web ACL and each rule, billed hourly, plus per-request charges) and Bedrock are not free-tier. For four days the total should be small, but check current pricing and use your credits. Request extra credits from the organisers if needed, and tear everything down afterwards.

## 12. Data model

- **traffic\_counters:** key is minute bucket + IP + path. Holds request count, error counts, login failures, latency sum. TTL about 2 hours.
- **request\_sample:** capped recent request records (time, IP, path, method, user-agent hash, session id, status). TTL about 30 minutes. Used by the Validator.
- **incidents:** id, status, type, severity, features, analysis, proposal, policy decision, sandbox result, approval, applied actions, verification, report.
- **memory:** incident signature to best mitigation, success count, last seen.
- **config:** feature flags (degraded\_mode, breaker\_on, agents\_paused) and saved rollback values.

**Sandbox honesty note.** The Validator estimates collateral damage using behavioural proxies: sessions that browse widely, add to cart or check out count as genuine. In the demo, the simulator’s hidden ground-truth labels are used only to score accuracy and are never given to the agent.

## 13. Build plan (vibe-coding friendly)

Work in thin vertical slices, commit often, and keep every component runnable on its own. Use one focused prompt per component, ask for tests against simulated data, and keep a running README.

**Right now (first hour)**

- Check in on the Winter Hacks page, verify student status on AWS Builder Center, join the Discord.
- Create the AWS account or credits, request Bedrock model access, pick one region where everything is available.
- Create the public repo and make the first commit now so history matches the event window.
- Run the Day-1 spikes in section 16.

**Day 1, Thu Dec 17: foundation**

- IaC skeleton, shop API and simple storefront, WAF web ACL attached to the API with an empty IP set and logging on.
- Telemetry middleware writing counters and request samples.
- Simulator with three profiles: normal browsing, flash sale, bot flood.
- *Done when:* simulator traffic shows up in DynamoDB and WAF metrics, and manually adding an IP to the IP set changes responses.

**Day 2, Fri Dec 18: the brain**

- Watcher with rolling baseline, feature extraction, rule-based classifier.
- Analyst and Planner agents with strict JSON schema output.
- Cedar policy gate, mitigation functions with saved rollback values (WAF rate rule, IP block, flags).
- *Done when:* a CLI run of the bot-flood scenario produces a complete incident JSON with analysis, proposal and policy decision.

**Day 3, Sat Dec 19: workflow and UI**

- Step Functions workflow with approval pause, sandbox Validator, Verifier and automatic rollback.
- Dashboard: live traffic chart, snow-level indicator, incident card with evidence and sandbox result, Approve and Reject, timeline, kill switch, Cognito login.
- Flash-sale handling, degraded mode, circuit breaker, incident report, incident memory.
- *Done when:* all scenarios run end to end twice in a row without manual fixes.

**Day 4, Sun Dec 20: freeze, record, submit**

- Feature freeze around noon IST. Only bug fixes after that.
- Rehearse the demo three times, record the video, write the README with architecture diagram, write the submission writeup.
- Submit several hours before the midnight IST cutoff. Do not wait for the last hour.

## 14. Demo plan and 3-minute video script

The video is the only thing judges see. Aim for about 2:45 and test it on a signed-out browser.

| Time | Show | Say |
| --- | --- | --- |
| 0:00–0:20 | Frosty Finds on sale night, traffic graph climbing | Meera, solo owner, biggest night of the year, no security team |
| 0:20–0:40 | Simple architecture with AWS service names, then the WAF console | Frostwatch is the judgment layer on top of real AWS controls |
| 0:40–1:25 | Bot flood: dashboard moves to Snowstorm, Analyst card, sandbox result, tap Approve, new WAF rule appears in console, graph recovers | Detects, explains, tests the fix, asks, applies, verifies |
| 1:25–1:55 | Flash-sale surge: Frostwatch says genuine demand, blocks nobody, scales and enables degraded mode | Knows a crowd from a crowbar |
| 1:55–2:15 | Cedar forbids a risky proposal, then a rollback or the kill switch | The agent cannot do anything the owner has not allowed |
| 2:15–2:35 | Repeat the bot attack, memory recognises it and proposes the proven fix faster | It learns from each night |
| 2:35–2:50 | Incident report and one-line impact | Who it helps, where AWS fits, what is next |

## 15. How this maps to the judging criteria

| Criterion | What we show |
| --- | --- |
| Idea and impact | A named owner, a real sale-night moment, losses avoided by not blocking real shoppers |
| Built on AWS | WAF, API Gateway, Lambda, DynamoDB, Step Functions, Bedrock, Strands, Cedar, Cognito, Amplify, CloudWatch, shown live in the video |
| Design and usability | One-tap approvals, plain English, snow-level scale, mobile-friendly dashboard |
| Execution | Three scenarios working end to end with real AWS changes. One working flow beats five half-built ones |
| Demo video | Problem first, one clear story, AWS visible on screen, under three minutes |

## 16. Risks and Day-1 spikes

| Risk | Mitigation |
| --- | --- |
| All simulated traffic comes from one IP, so IP-based logic looks fake | Spike: test WAF matching on the X-Forwarded-For header with forwarded-IP config. Fallback: identify attackers by header or user-agent signature |
| WAF rate-based rules and updates take time to take effect | Rehearse timing, use IP set blocks for fast effect, show the rule in the console, trim waiting time in the edit. Do not claim real-time |
| Bedrock model access or quota problems | Request access today. Fallback: rules-only classification with templated explanations |
| LLM output varies between runs | Low temperature, JSON schema, retry, deterministic rule fallback, rehearse before recording |
| Cedar packaging for Lambda is awkward | Build for Lambda’s Linux platform, or use a container-image Lambda. Alternatives: Cedar WASM or Amazon Verified Permissions |
| Cost leakage | Use credits, request more, tear down WAF and Bedrock usage after judging |
| A security tool with an open approve button is embarrassing | Cognito login on the dashboard, least-privilege roles, no secrets in the repo |
| Scope creep | Freeze the Must list by Saturday night |
| Repo history does not match event dates | Start from a fresh repo today, commit often, import no old code |

## 17. Priorities and cut order

- **Must:** store and simulator, telemetry, Watcher, classifier, Analyst, real WAF mitigation, Step Functions approval, dashboard approval, sandbox validator, verification.
- **Should:** Cedar gate, automatic rollback, incident report, degraded mode.
- **Could:** incident memory, circuit breaker, SNS email alert, polish.
- **Cut order if time runs short:** memory first, then circuit breaker, then email alert. Adjust the video script to match.

**Phase 2 (after every Must and Should item runs end to end):** honeypots, then intrusion detection, then the dependency graph, then predictive failure detection. Details are in section 20.

## 18. Submission checklist

- [ ] Checked in to Winter Hacks and student status verified on AWS Builder Center.
- [ ] Public repo with commits only inside the event window and no secrets.
- [ ] README with architecture diagram, setup steps and scenario instructions.
- [ ] Demo video under 3 minutes, uploaded to YouTube as public or unlisted, link tested while signed out.
- [ ] Video clearly shows the AWS pieces working.
- [ ] Writeup: the problem, who it is for, what you built, where AWS fits, AI coding tools used, what is next.
- [ ] Submitted on the official form well before midnight IST on Dec 20.
- [ ] Teardown plan for WAF and Bedrock usage after judging.

## 19. Decisions so far and open items

**Decided:** solo vibe-coded build, working name Frostwatch, real AWS WAF mitigations, approval on a web dashboard, three core incident scenarios, with four Phase 2 security modules added after the core loop works.

**Still open:** AWS region, Bedrock model choice, shop name and branding, whether to add an SNS email alert so the owner is pinged when approval is needed.

## 20. Phase 2: four security-intelligence modules, built after the core loop works

Frostwatch adds four small-scale modules once the Must and Should items in section 17 run end to end. Each one adds a new signal or view to the same pipeline (Watcher, Analyst, Planner, policy gate, sandbox, approval, apply, verify) instead of becoming a separate product.

| Module | What it does at demo scale | How it is built on AWS | Demo moment |
| --- | --- | --- | --- |
| Intrusion detection | Spots attempted break-ins at the application layer: credential stuffing followed by a successful login, vulnerability scanning (many 404s on probe paths such as /.env and /admin), and injection probes | AWS managed WAF rule groups for SQL injection, common exploits and known bad inputs run in Count mode as sensors. The Watcher reads WAF logs and labels, adds its own behaviour rules for stuffing and scanning, and proposes promoting a rule to Block or locking an account | An attacker probes the store. Frostwatch names the attack type and proposes a fix, and the sandbox shows it would have blocked the probes and touched no genuine request |
| Honeypots | Decoy endpoints and fake secrets that no real shopper would ever touch: /admin, /wp-login.php, /.env, a fake admin login, a fake 100%-off coupon code | Extra API Gateway routes backed by a small Lambda that returns canned fake responses and writes each hit to DynamoDB. The Watcher treats a hit as a high-confidence signal | One hit flags the attacker within seconds. Frostwatch proposes a one-hour IP block with an automatic removal timer |
| Dependency graph | A live map of how the shop’s parts depend on each other, coloured by health, with the blast radius of each incident | X-Ray active tracing on API Gateway and Lambda. The GetServiceGraph API returns nodes, edges, latency and errors, and the React dashboard draws them (React Flow or Cytoscape) | The inventory service slows down: its node turns red and checkout turns amber. The Analyst names inventory as root cause and the graph shows what the circuit breaker protects |
| Predictive failure detection | Warns minutes before a limit is reached, using trend extrapolation rather than black-box ML | The Watcher fits a trend line (least squares or Holt-Winters) to recent latency, error rate, Lambda concurrency and DynamoDB throttles, estimates time to breach, and raises an early warning with a pre-emptive fix | A slow ramp-up scenario: “Checkout latency will cross 2 s in about 7 minutes.” The owner approves early scaling and the failure never happens |

**Honest framing for the video and writeup.** This is application-layer intrusion detection (attempted intrusions at the web edge), not host or endpoint detection. The predictor extrapolates trends and does not foresee every failure. The graph is only as complete as the services that are traced.

**Build order (best value for effort first)**

1. **Honeypots.** *Done when* a hit appears on the dashboard within seconds and opens an incident.
2. **Intrusion detection.** Add WAF Count-mode sensors first, then the scanner and credential-stuffing behaviour rules. *Done when* each of three simulated attacks (scan, stuffing, injection probe) opens a correctly named incident.
3. **Dependency graph.** Turn on tracing, raise the X-Ray sampling rate so demo traffic is fully traced (the default is low), then draw the graph. *Done when* the chaos switch on the inventory service turns its node red within a minute. Fallback: a static topology file coloured with CloudWatch metrics.
4. **Predictive failure detection.** Add the trend fit and a slow-ramp scenario. *Done when* the warning fires before the metric crosses its limit and the dashboard shows the lead time.

**New incident types and responses**

| Incident | Response | Autonomy |
| --- | --- | --- |
| Honeypot hit | Temporary IP block (one hour) with a removal timer | Auto-apply allowed, because no genuine shopper reaches a honeypot |
| Vulnerability scanning | IP block plus a rate limit on repeated 404s | Needs approval |
| Credential stuffing or account takeover | Rate limit on /login, lock the affected account and require a password reset | Needs approval |
| Injection probe | Promote the matching WAF managed rule from Count to Block | Needs approval |
| Predicted breach | Pre-emptive capacity increase or degraded mode | Auto-apply if reversible, otherwise approval |

**Data additions:** `honeypot_hits` (time, IP, path, user-agent hash, payload sample), `forecasts` (metric, fitted trend, estimated time to breach) and a cached `service_graph` snapshot.

**Safety rules for Phase 2.** Honeypots are isolated, return canned content, never execute input and hold no real data. The Cedar policy allows auto-apply for a honeypot-confirmed block only when it is temporary (60 minutes or less). Attack simulations run only against your own demo stack, never against third-party sites.

**Keeping the 3-minute video focused.** Show at most two Phase 2 modules on screen: the honeypot trigger at the start of the bot-attack segment, and the dependency graph in the slow-service moment. Cover the other two with a five-second cutaway or the README, and claim only what is shown.
