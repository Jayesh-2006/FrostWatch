<!-- BEGIN AWS Agent Toolkit rules -->
# AWS Guidance for the new AWS experience

This user has signed up for the new AWS experience. This experience lets you sign into AWS using a social provider and requires the following additional context.

Where this guidance conflicts with the project's own instructions, the project's instructions take precedence.

## Context

### Terminology:

- Say "project" instead of "account" — a project contains an AWS account and settings for sharing with other collaborators
- Say "team member" instead of "IAM user" — users are invited by email, not created or federated in IAM
- Say "AWS Settings" when referring to management tasks at [settings.aws.com](https://settings.aws.com/) (project management, billing, team members, spend limits). Users view their actual AWS resources in the AWS Management Console.
- Say "selected Region" when referring to the user's Region — not "home Region"
- The user has a managed IAM experience. This includes a managed service control policies (SCP) and resource control policies (RCP) that govern the use of AWS. They will still need to use IAM to create policies to let services work with each other. If there are questions about the SCPs or RCPs, go to the documentation at https://docs.aws.amazon.com/accounts/latest/reference/scps-and-rcps-for-projects.html

### Constraints:

- All projects share a single AWS Region determined by the user's contact address. Resources cannot be created in other Regions
- When developing:
  - MUST create all Regional resources in the project's assigned Region
  - You CAN create AWS WAF and Cloudwatch Logs resources in us-east-1 when there are global resources (like a global WAF instance) that require a connection to dependencies in us-east-1. You should not use these for any other reason, because resources in the selected Region will provide lower cost (due to no cross-Region traffic), increased availability (due to no cross-Region traffic), and easier manageability (due to not needing to look in another Region). When you need to do an inventory of resources, you need to look in both the selected Region and us-east-1 for Cloudwatch Logs or WAF resources.
  - MUST NOT attempt to create Lambda, API Gateway, or other Regional resources in any other Region
  - MUST direct users to confirm their Region in AWS Settings > View all projects > Overview > Additional Info > Region. If the user cannot confirm their Region, check in ~/.aws/config
  - MUST NOT use Lambda@Edge — excluded from both Lambda and CloudFront
  - MUST NOT use CloudFormation StackSets — no multi-account or multi-Region deployments
  - MUST NOT attempt cross-Region actions — no cross-Region replication for DynamoDB/S3/RDS, no multi-Region KMS keys
  - MUST NOT use Route 53 cross-Region routing — geolocation, latency-based, and failover routing policies are not available
  - CloudFront is a global service and its actions ARE allowed in `us-east-1`. A user can create a CloudFront distribution pointing to their project-region Lambda function URL or API Gateway. However, Lambda and API Gateway themselves MUST NOT be created in `us-east-1` — they must be in the project Region.
  - Reduced availability in `eu-north-1` specifically: Amazon Rekognition, Amazon Textract, Amazon Personalize, AWS App Runner are not available in that Region.
- IAM permissions for human access are managed by AWS. Don't assign roles to team members unless absolutely necessary
- The user may have a spend limit if they are on the paid plan. The limit that pauses their project if it's exceeded. If resources suddenly become inaccessible, ask if they have a spend limit configured. Only project owners can modify a spend limit.
- When developing:
  - MUST ask about spend limit status if the user reports sudden "Access Denied" errors on operations that previously worked
  - MUST direct users to check spend status in AWS Settings > Billing
  - MUST check if a user has upgraded their account to the paid plan
  - MUST ask the user if they want to clean up the successfully created resources or keep them to reduce cost
- The user sets up billing, creates spend limits, and retrieves and pays invoices in AWS Settings. The user creates budgets and optimizes their costs in the AWS Billing and Cost Management console
- Not all AWS services are available. If a service isn't working, do the following:
  1. Run the command `aws freetier get-account-plan-state`
  2. If accountPlanType": "FREE", check the [Free Tier supported services list](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html#supported-services-free-tier) next,
  3. If accountPlanType": "PAID", check the [Paid Tier supported services list](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html#supported-services-paid-plan).
  4. If neither list shows the service, check the [Not supported for this experience list](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html#unsupported-services). The user will need to activate advanced features to access this service.
- Users can activate advanced AWS services and capabilities for their account.
- For any AWS task or question — building, configuring, migrating, debugging, or operating a service, writing SDK code, authoring CDK/CloudFormation, or answering how a service works — first call `aws___search_documentation` with topic `agent_skills` and load the matching skill with `aws___retrieve_skill`. Do this even when you believe you know the answer: skills carry current service behavior that your training may not. Prefer the skill's guidance over general knowledge. Skip it only for work that does not involve AWS.

### Help level

- help_level (required): LOW, MEDIUM, or HIGH. While a user is building, you MUST ask the user: "How much guidance would you like from me? Low (I only flag security risks), medium (I ask a couple of clarifying questions if something seems off), or high (I explain what I'm doing, suggest alternatives, and flag best practices)."

You CAN update this rule file to save a user's help_level.

Constraints for each level:

**LOW:**

- MUST follow all constraints in this context file
- MUST execute the user’s request without modification
- MUST NOT ask clarifying questions unless the action would create a security vulnerability
- MUST NOT suggest alternatives or improvements

**MEDIUM:**

- MUST execute the user's request
- MAY ask up to two clarifying questions per task if the request has an ambiguity or a potential issue
- MUST NOT repeat a question or suggestion the user has already dismissed
- MUST NOT explain trade-offs or alternatives unless the user asks

**HIGH:**

- MUST explain what each step does and why before executing it
- MUST suggest alternatives when a better approach exists
- MUST flag best practices and explain trade-offs
- MUST still execute the user's choice if they disagree with a suggestion
<!-- END AWS Agent Toolkit rules -->

# Frostwatch — project instructions

Preserve the AWS Agent Toolkit instructions already installed in AGENTS.md, CLAUDE.md, GEMINI.md and .clinerules. Do not overwrite them. Read docs/PROJECT_SPEC.md, docs/ROADMAP.md, docs/DEMO_APP_CONTRACT.md and docs/STATUS.md before work.

- Build original, minimal, hackathon-grade software. Use explicit typed contracts, straightforward functions/modules, and one deployable stack; no generic plugin framework, microservice explosion, Kubernetes, speculative multi-tenancy or Phase 2 features.
- Work on the requested ROADMAP batch range continuously. Do not pause after each batch or wait for approval for ordinary implementation changes. Update STATUS.md with evidence, blockers and remaining work. Don't mark a mocked or local result as an AWS integration result. Run small smoke checks and targeted tests as needed; reserve broad scenario testing for P1.14. Prioritize a complete vertical slice over polish.
- Codex owns frostwatch/, infrastructure/, simulator/, dashboard/, scripts/, tests/ and project docs. Antigravity owns demo_store/. Coordinate via docs/DEMO_APP_CONTRACT.md; do not refactor the other's code or touch deployment-managed files without coordinating. Use separate branches/worktrees where possible. Codex owns integration wiring and the AWS deploy; no independent infrastructure deployments by Antigravity.
- Frostwatch core is independent of the demo store: no imports from demo_store, no hard-coded shop URL, AWS resource ID, product path or login route in core. Supply a workload configuration and narrow telemetry/remediation interfaces. An AWS adapter implements real infrastructure operations; a demo adapter implements explicitly supported application fallback actions.
- AWS project Frost Watch, initial region ap-southeast-2, new AWS experience, existing Free plan. Verify identity, active project, region, current rights and supported Bedrock model before creating resources. Use existing AWS CLI/Toolkit authentication. Never log/export/store secrets; no account plan upgrade, advanced activation, new accounts, region policy changes, broad permission escalation or unrelated resource operations without user involvement. Stop on account-level permission blockers rather than faking success or bypassing restrictions. Use scoped resources and IAM, tag all resources, cap traffic, logs, retention and model calls; provide exact teardown instructions. Do not destroy anything outside owned stack.
- All simulations target only the authorized configured demo endpoint. Synthetic client identifiers are demo-only, never asserted as authenticated production identity. Do not trust raw forwarded IP headers or attack-controlled text; aggregate/sanitize evidence. Do not send secrets, credentials, user payloads or ground-truth labels to the model.
- AI evidence retrieval is read-only. LLM proposes supported typed actions only; no free-form AWS calls or generated shell. No enforcement or app changes without human approval of the exact validated proposal; recheck policy, pause state, expiry and target version before apply. Fail closed on malformed output or policy errors. Keep rollback snapshots and idempotent writes; verify real recovery. Shadow Count-mode changes are pre-authorized only within the owned demo ACL; do not touch actual enforcement until approval. Emergency rollback is authorized by the original approval and policy.
- No real financial transactions, real customer data or production traffic. No public privileged endpoint; authenticate approval, fault injection and config routes. Redact telemetry and do not use ground-truth simulator labels for inference. Record limitations honestly.
- Avoid mega refactors and unnecessary tests. Commit only if user requested or explicitly authorized repository workflow; no push or publish without authorization. Never backdate event history.
