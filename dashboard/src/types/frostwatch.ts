export type DataProvenance =
  | "saved_fixture"
  | "captured_aws_snapshot"
  | "imported_file"
  | "live_api";

export type IncidentPrimaryType =
  | "bot_flood"
  | "scraping"
  | "slow_database"
  | "genuine_surge"
  | "mixed"
  | "unknown";

export type HypothesisType =
  | "bot_flood"
  | "scraping"
  | "slow_database"
  | "genuine_surge";

export type HypothesisAssessment = "supported" | "possible" | "contradicted";

export type IncidentSeverity = "low" | "medium" | "high";

export type IncidentState =
  | "DETECTED"
  | "INVESTIGATING"
  | "PLANNED"
  | "VALIDATING"
  | "PENDING_APPROVAL"
  | "APPLYING"
  | "VERIFYING"
  | "RESOLVED"
  | "ROLLING_BACK"
  | "ROLLED_BACK"
  | "REJECTED"
  | "OBSERVED"
  | "EXPIRED"
  | "FAILED"
  | "NEEDS_REVIEW";

export type WatcherDecision =
  | "normal"
  | "insufficient_evidence"
  | "anomaly"
  | "duplicate"
  | "cooldown";

export type EvidenceBlockId = "traffic" | "login" | "catalog";

export interface WorkloadConfig {
  workload_id: string;
  aws_region: string;
  routes: Record<string, string>;
  allowed_mitigation_scopes: string[];
  fallback_capability: string;
  window_minutes: number;
  max_live_rps: number;
  max_live_requests: number;
  sample_limit_per_minute: number;
  sample_ttl_seconds: number;
  aggregate_ttl_seconds: number;
}

export interface TimeWindow {
  start: string;
  end: string;
}

export interface RouteMetricsSummary {
  app_requests: number;
  app_4xx: number;
  app_5xx: number;
  app_error_rate: number | null;
  app_p95_ms: number | null;
  app_latency_n: number;
  dependency_p95_ms: number | null;
  dependency_latency_n: number;
  dependency_errors: number;
  login_failures: number;
  cart_added: number;
  checkout_completed: number;
  distinct_app_clients: number;
  app_requests_with_client: number;
  top_app_client_requests: number;
  waf_requests: number;
  waf_allowed: number;
  waf_terminated: number;
}

export interface TelemetryMinute extends RouteMetricsSummary {
  start: string;
  end: string;
  observed_requests: number;
  sample_n: number;
  routes: Record<string, RouteMetricsSummary>;
}

export interface SourceCoverageStatus {
  log_records_read?: number;
  normalized?: number;
  outside_window?: number;
  ignored?: number;
  malformed?: number;
  truncated?: boolean;
  available?: boolean;
  latest_ingestion?: string | null;
}

export interface TelemetryCoverage {
  source?: string;
  collected_at?: string;
  app?: SourceCoverageStatus;
  waf?: SourceCoverageStatus;
  read_limit_per_source?: number;
  joined_app_waf?: number;
  app_without_waf_match?: number;
  waf_without_app_match?: number;
  app_missing_request_id?: number;
  waf_missing_request_id?: number;
  late_events_possible?: boolean;
}

export interface TelemetrySummary extends RouteMetricsSummary {
  window_start: string;
  window_end: string;
  observed_requests: number;
  sample_n: number;
  coverage: TelemetryCoverage;
}

export interface TelemetryCapture {
  summary: TelemetrySummary;
  minutes: TelemetryMinute[];
  records_written?: number;
}

export interface EvidenceMetrics {
  requests: number;
  share_of_app: number | null;
  peak_requests_in_one_second: number | null;
  app_p95_ms: number | null;
  app_latency_n: number;
  dependency_p95_ms: number | null;
  dependency_latency_n: number;
  dependency_errors: number;
  error_5xx_rate: number | null;
  login_failures: number;
  login_failure_rate: number | null;
  login_outcomes: number | null;
  distinct_clients: number;
  client_coverage: number | null;
  top_client_share: number | null;
  median_session_interval_s: number | null;
  session_interval_n: number | null;
  requests_from_failed_login_clients: number | null;
  cart_adds: number;
  checkouts: number;
  waf_requests: number;
  waf_terminated: number;
}

export interface EvidenceBlock {
  id: EvidenceBlockId | string;
  metrics: {
    current: EvidenceMetrics;
    baseline: EvidenceMetrics;
  };
}

export interface Hypothesis {
  type: HypothesisType;
  assessment: HypothesisAssessment;
  reason: string;
  evidence_refs: string[];
}

export interface ModelUsage {
  model_calls: number;
  model_id?: string;
  evidence_reads?: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface ProposedAction {
  action_id: string;
  type: "observe" | "waf_rate_limit" | "enable_cached_reads" | string;
  target_ref: string;
  route_group: string | null;
  parameters: Record<string, string | number | boolean>;
  ttl_seconds: number;
  reversible: boolean;
  requires_approval: boolean;
  rationale: string;
  expected_signal: string;
  evidence_refs: string[];
}

// Optional additive interfaces reserved for P1.8–P1.12 backend extensions.
export interface SandboxCandidateComparison {
  action_id: string;
  verdict?: "accepted" | "rejected" | "unknown";
  sample_count?: number;
  estimated_legit_impact_pct?: number | null;
  suspicious_restricted_pct?: number | null;
  cache_freshness_ok?: boolean | null;
  cache_age_seconds?: number | null;
  uncertainty?: string | null;
  reason?: string | null;
}

export interface SandboxValidationResult {
  status?: string;
  window?: TimeWindow;
  sample_count?: number;
  candidate_comparisons?: SandboxCandidateComparison[];
  count_mode_observation?: Record<string, unknown> | null;
  notes?: string;
  evaluated_at?: string;
}

export interface PolicyEvaluation {
  decision?: "AutoApply" | "RequestApproval" | "Forbid" | string;
  allowed?: boolean;
  proposal_digest?: string;
  expires_at?: string;
  cedar_policy_version?: string;
  reasons?: string[];
}

export interface ApprovalRecord {
  status?: "pending" | "approved" | "rejected" | "expired" | string;
  proposal_digest?: string;
  decided_by?: string;
  decided_at?: string;
  expires_at?: string;
  comment?: string;
}

export interface ExecutionRecord {
  status?: string;
  applied_actions?: Array<{
    action_id: string;
    target_ref?: string;
    applied_at?: string;
    expires_at?: string;
    snapshot_id?: string;
  }>;
  rollback_snapshot_available?: boolean;
}

export interface VerificationResult {
  status?: string;
  verified_at?: string;
  rollback_triggered?: boolean;
  rollback_verified?: boolean;
  summary?: string;
  before_after?: Record<string, unknown>;
}

export interface AuditEvent {
  timestamp: string;
  state: string;
  actor?: string;
  message: string;
}

export interface IncidentRecord {
  schema_version: number;
  incident_id: string;
  workload_id: string;
  opened_at: string;
  observation_window: TimeWindow;
  baseline_window: TimeWindow;
  state: IncidentState;
  watcher_signals: string[];
  initial_hypotheses: string[];
  analysis_source: "bedrock" | "rules" | string;
  analysis_error: string | null;
  model_usage: ModelUsage;
  primary_type: IncidentPrimaryType;
  confidence: number;
  severity: IncidentSeverity;
  summary: string;
  evidence_refs: string[];
  hypotheses: Hypothesis[];
  evidence: EvidenceBlock[];
  coverage: TelemetryCoverage;
  proposed_actions: ProposedAction[];
  // Additive P1.8–P1.12 extension fields (optional, never invented client-side)
  selected_action?: string | null;
  validation?: SandboxValidationResult | null;
  policy?: PolicyEvaluation | null;
  approval?: ApprovalRecord | null;
  execution?: ExecutionRecord | null;
  verification?: VerificationResult | null;
  audit_events?: AuditEvent[] | null;
}

export interface WatcherEvaluationEntry {
  record_key: string;
  scenario?: string;
  requests?: number;
  decision: WatcherDecision;
  provenance: DataProvenance;
  source_label: string;
  incident: IncidentRecord | null;
}

export interface LiveApiConfig {
  baseUrl: string;
  bearerToken: string;
  workloadId: string;
  pollIntervalMs: number;
}
