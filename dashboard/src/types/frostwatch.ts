export type DataProvenance =
  | "saved_fixture"
  | "mock_lifecycle_replay"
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
  | "NORMAL"
  | "NEW_ANOMALY"
  | "EXISTING_INCIDENT_UPDATED"
  | "INVESTIGATION_PENDING"
  | "INVESTIGATION_CAPACITY"
  | "normal"
  | "insufficient_evidence"
  | "anomaly"
  | "duplicate"
  | "stale"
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
  app_success?: number | null;
  app_success_rate?: number | null;
  app_4xx: number;
  app_4xx_rate?: number | null;
  app_5xx: number;
  app_5xx_rate?: number | null;
  app_error_rate: number | null;
  app_p50_ms?: number | null;
  app_p95_ms: number | null;
  app_latency_n: number;
  dependency_p50_ms?: number | null;
  dependency_p95_ms: number | null;
  dependency_latency_n: number;
  dependency_errors: number;
  login_failures: number;
  login_outcomes?: number;
  median_session_interval_s?: number | null;
  session_interval_n?: number;
  peak_second_requests?: number;
  rapid_repeat_requests?: number;
  cart_added: number;
  checkout_completed: number;
  distinct_app_clients: number;
  app_requests_with_client: number;
  top_app_client_requests: number;
  top_two_app_client_requests?: number;
  waf_requests: number;
  waf_allowed: number;
  waf_blocked?: number | null;
  waf_terminated: number;
}

export interface WafRuleDetail {
  rule_id: string;
  owner: "admin_permanent" | "frostwatch_dynamic" | string;
  action: "ALLOW" | "BLOCK" | "COUNT" | "CAPTCHA" | "CHALLENGE" | string;
  matched_requests: number;
  scope?: string | null;
  limit_per_minute?: number | null;
  expires_at?: string | null;
}

export interface WafRuleGroupActivity {
  rule_count: number | null;
  matched_requests: number | null;
  blocked_requests: number | null;
  counted_requests: number | null;
  rules?: WafRuleDetail[];
}

export interface WafRuleActivity {
  permanent_rules?: WafRuleGroupActivity | null;
  dynamic_rules?: WafRuleGroupActivity | null;
  source?: "waf_logs" | "waf_get_web_acl" | "combined" | "unavailable" | string;
}

export interface EndpointTrafficRow {
  route_group: string;
  method: string;
  path_pattern: string;
  app_requests: number;
  waf_requests: number;
  waf_allowed: number;
  waf_blocked: number | null;
  app_success: number | null;
  app_4xx: number;
  app_5xx: number;
  app_p95_ms: number | null;
}

export interface TelemetryFreshness {
  status: "fresh" | "delayed" | "partial" | "stale" | "missing" | string;
  collected_at: string | null;
  observation_end: string | null;
  newest_app_log_at?: string | null;
  newest_waf_log_at?: string | null;
  age_seconds: number | null;
  lag_seconds?: number | null;
  window_seconds?: number | null;
  settling_buffer_seconds?: number | null;
  stale_threshold_seconds?: number;
  has_data: boolean;
  idle_confirmed?: boolean;
  coverage_state?: "complete" | "pending_ingestion" | "incomplete" | "pending_idle_confirmation" | "unconfirmed";
  baseline_window_minutes?: number | null;
}

export interface WatcherStatus {
  status: "healthy" | "degraded" | "stale" | "running" | "delayed" | "error" | "paused" | "unknown" | string;
  interval_seconds?: number | null;
  observation_window_seconds?: number | null;
  baseline_window_minutes?: number | null;
  baseline_minutes_collected?: number | null;
  baseline_frozen?: boolean | null;
  baseline_ready?: boolean;
  pending_investigations?: { observation_end: string; signals: string[]; hypotheses: string[]; eligible_at: string }[];
  last_run_at?: string | null;
  last_success_at?: string | null;
  last_decision?: WatcherDecision | "worker_busy" | "stale_schedule" | string | null;
  last_error?: string | null;
  consecutive_failures?: number | null;
  cooldown_until?: string | null;
  cooldown_expires_at?: string | null;
}

export interface IncidentTotals {
  total_incidents: number;
  incident_counted_at: string;
  bedrock_calls_today: number;
  bedrock_date_utc: string;
}

export interface CurrentIncidentSummary {
  incident_id: string;
  primary_type: IncidentPrimaryType | string;
  severity: IncidentSeverity | string;
  state: IncidentState | string;
  opened_at?: string | null;
  approval_status?: string | null;
  approval_expires_at?: string | null;
}

export interface ActiveMitigationSummary {
  incident_id?: string | null;
  action_id?: string | null;
  type: "waf_rate_limit" | "enable_cached_reads" | string;
  route_group?: string | null;
  state: IncidentState | string;
  applied_at?: string | null;
  expires_at?: string | null;
  rule_name?: string | null;
  rule_owner?: "frostwatch_dynamic" | string | null;
  rollback_status?: string | null;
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
  acl_binding?: string;
  collected_at?: string;
  app?: SourceCoverageStatus;
  waf?: SourceCoverageStatus;
  read_limit_per_source?: number;
  joined_app_waf?: number;
  app_without_waf_match?: number;
  app_waf_scope_mismatches?: number;
  waf_without_app_match?: number;
  waf_unjoined_allows?: number;
  app_missing_request_id?: number;
  waf_missing_request_id?: number;
  late_events_possible?: boolean;
  replay?: {
    complete: boolean;
    reason: string | null;
    rate_complete: boolean;
    rate_reason: string | null;
    retained_events: number;
    limit?: number;
  };
}

export interface TelemetrySummary extends RouteMetricsSummary {
  window_start: string;
  window_end: string;
  window_seconds?: number | null;
  total_incoming_requests?: number | null;
  request_rate_rps?: number | null;
  app_request_rate_rps?: number | null;
  waf_request_rate_rps?: number | null;
  waf_rules?: WafRuleActivity | null;
  routes?: Record<string, RouteMetricsSummary>;
  endpoint_breakdown?: EndpointTrafficRow[];
  observed_requests: number;
  sample_n: number;
  coverage: TelemetryCoverage;
}

export interface LiveTelemetryPreview {
  window: TimeWindow;
  app_requests: number | null;
  waf_requests: number | null;
  newest_app_at: string | null;
  newest_waf_at: string | null;
  minutes: (Pick<TelemetryMinute, "start" | "end"> & {
    app_requests: number | null;
    waf_allowed: number | null;
    waf_terminated: number | null;
    waf_blocked: number | null;
    app_p95_ms: number | null;
    dependency_p95_ms: number | null;
    app_4xx: number | null;
    app_5xx: number | null;
    login_failures: number | null;
    cart_added: number | null;
    checkout_completed: number | null;
  })[];
}

export interface TelemetryCapture {
  window?: TimeWindow;
  freshness?: TelemetryFreshness | null;
  summary: TelemetrySummary;
  minutes: TelemetryMinute[];
  live_preview?: LiveTelemetryPreview | null;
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
  conflicting_evidence_refs?: string[];
  measurements?: Array<{
    evidence_ref: string;
    metric: string;
    current: number | null;
    baseline: number | null;
    series?: "recent_minutes" | "healthy_minutes";
    minute_start?: string;
  }>;
  limitations?: string[];
}

export interface ModelUsage {
  model_calls: number;
  model_id?: string;
  strategy?: "rules" | "fixed" | "adaptive";
  transport_calls?: number;
  tool_calls?: number;
  tool_attempts?: number;
  evidence_chars?: number;
  elapsed_ms?: number;
  evidence_reads?: number;
  finding_submissions?: number;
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

export interface SandboxRateEstimate {
  legitimate_proxy_n: number;
  legitimate_proxy_disrupted: number;
  legitimate_proxy_disruption_fraction: number | null;
  scoped_legitimate_proxy_n?: number;
  scoped_legitimate_proxy_disruption_fraction?: number | null;
  suspicious_proxy_n: number;
  suspicious_proxy_reduced: number;
  suspicious_proxy_reduction_fraction: number | null;
  unknown_n: number;
  unknown_affected: number;
  would_limit_total: number;
}

export interface SandboxCacheEstimate {
  catalog_read_sample_n: number;
  potential_live_dependency_reads_avoided_in_sample: number;
  observed_dependency_p95_ms: number | null;
  baseline_dependency_p95_ms: number | null;
}

export interface SandboxCacheObservation {
  source: string;
  checked_at: string;
  snapshot_age_seconds: number | null;
  max_age_seconds: number;
  served_cached_read: boolean;
  observed_read_ms: number | null;
  fresh_for_candidate_ttl: boolean;
}

export interface SandboxResult {
  action_id: string;
  kind: "prediction" | string;
  method: "rolling_rate_replay" | "cache_eligibility" | "none" | string;
  status: "supported" | "rejected" | "insufficient_evidence" | "observe" | string;
  reason: string;
  window: TimeWindow;
  coverage: {
    sample_n: number;
    observed_requests: number;
    replay_complete?: boolean;
    rate_key_source?: string;
    scoped_samples?: number;
    scoped_samples_with_key?: number;
    observed_minute_samples?: number;
  };
  estimate: SandboxRateEstimate | SandboxCacheEstimate | null;
  cache_observation: SandboxCacheObservation | null;
}

export interface PolicyEvaluation {
  decision: "RequestApproval" | "Forbid" | "ApplyApproved" | string;
  allowed: boolean;
  cedar_policy_version?: string;
  reasons: string[];
  proposal_digest?: string;
  expires_at?: string;
}

export interface ApprovalRecord {
  status: "pending" | "approved" | "rejected" | "expired" | string;
  proposal_digest: string;
  expires_at: string;
  decided_by?: string;
  decided_at?: string;
}

export interface AppliedActionEntry {
  action_id: string;
  target_ref: string;
  applied_at: string;
  expires_at: string;
  snapshot_id: string;
}

export interface ExecutionRecord {
  status:
    | "applying"
    | "submitted"
    | "confirmed"
    | "denied"
    | "apply_uncertain"
    | "restored"
    | string;
  error?: string;
  applied_actions: AppliedActionEntry[];
  rollback_snapshot_available: boolean;
}

export interface MeasurementWindow {
  start: string;
  end: string;
  collected_at: string;
  source: "isolated" | "owned_cloudwatch" | string;
  target_binding: string;
  complete: boolean;
  scoped_requests: number;
  app_requests: number;
  app_5xx: number;
  suspicious_requests: number | null;
  owned_rule_blocks: number;
  cached_reads: number;
  scoped_p95_ms: number | null;
  shopper_probes: number;
  successful_shopper_probes: number;
  scope?: string | null;
  owned_rule?: string | null;
}

export interface VerificationResult {
  status: "waiting" | "recovered" | "regression" | "failed" | string;
  summary?: string;
  verified_at?: string;
  rollback_triggered?: boolean;
  rollback_verified?: boolean;
  before_after?: {
    before: MeasurementWindow;
    after: MeasurementWindow | null;
  };
}

export interface RollbackRecord {
  status: "pending" | "restored" | "failed" | string;
  reason: string;
  started_at: string;
  confirm_after?: string;
  verified_at?: string;
  error?: string;
}

export interface AuditEvent {
  timestamp: string;
  state: IncidentState | string;
  actor: string;
  message: string;
}

export interface IncidentReport {
  state: IncidentState | string;
  summary: string;
  action_id: string | null;
  verification: VerificationResult | null;
  rollback: RollbackRecord | null;
}

export interface IncidentRecord {
  schema_version: number;
  incident_id: string;
  workload_id: string;
  opened_at: string;
  observation_window: TimeWindow;
  latest_observation?: { window: TimeWindow; signals: string[]; hypotheses: string[]; settled: boolean };
  baseline_window: TimeWindow;
  baseline_minutes?: TimeWindow[];
  state: IncidentState;
  watcher_signals: string[];
  initial_hypotheses: string[];
  anomaly_streak?: number;
  signal_streaks?: Record<string, number>;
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
  evidence_sufficiency?: "sufficient" | "partial" | "insufficient";
  abstain?: boolean;
  hypothesis_validation?: Array<{ type: HypothesisType; reason: string }>;
  investigation_queries?: string[];
  investigation_evidence?: Array<{
    id: string;
    metrics: { current: Record<string, number | null>; baseline: Record<string, number | null> };
    limitations: string[];
    recent_minutes?: Array<Record<string, string | number | null>>;
    healthy_minutes?: Array<Record<string, string | number | null>>;
  }>;
  coverage: TelemetryCoverage;
  proposed_actions: ProposedAction[];
  sandbox_results?: SandboxResult[];
  selected_action?: string | null;
  selection_rationale?: string;
  policy?: PolicyEvaluation | null;
  approval?: ApprovalRecord | null;
  execution?: ExecutionRecord | null;
  verification?: VerificationResult | null;
  rollback?: RollbackRecord | null;
  audit_events?: AuditEvent[] | null;
  incident_report?: IncidentReport | null;
}

export interface WatcherEvaluationEntry {
  record_key: string;
  suite?: string;
  scenario?: string;
  requests?: number;
  decision: WatcherDecision;
  provenance: DataProvenance;
  source_label: string;
  incident: IncidentRecord | null;
}

export type OperatorPermissionRole = "operator" | "reader" | "none";

export interface CognitoAuthConfig {
  loginUrl: string;
  tokenUrl: string;
  clientId: string;
  redirectUri: string;
}

export interface AuthSession {
  mode: "pkce" | "manual_token";
  accessToken: string;
  refreshToken: string | null;
  tokenUse: "access";
  subject: string | null;
  username: string | null;
  groups: string[];
  role: OperatorPermissionRole;
  expiresAtMs: number | null;
  clientId: string | null;
  issuer: string | null;
}

export interface LiveApiConfig {
  baseUrl: string;
  workloadId: string;
  pollIntervalMs: number;
  cognito: CognitoAuthConfig;
}

export type SimulationScenario =
  | "normal"
  | "flash"
  | "slow"
  | "flood"
  | "scrape"
  | "login_abuse"
  | "checkout_abuse"
  | "burst"
  | "mixed";

export type SimulationMode = "live" | "offline";
export type SimulationIntensity = "moderate" | "high" | "severe" | "extreme";

export type SimulationStatus =
  | "QUEUED"
  | "STARTING"
  | "RUNNING"
  | "STOPPING"
  | "COMPLETED"
  | "STOPPED"
  | "FAILED"
  | "NEEDS_REVIEW";

export type StartSimulationRequest = {
  scenario: SimulationScenario;
  mode: SimulationMode;
  requests: number;
  rps: number;
} | {
  scenario: SimulationScenario;
  mode: "live";
  intensity: SimulationIntensity;
  duration_seconds: number;
};

export interface SimulationRun {
  simulation_id: string;
  scenario: SimulationScenario | string;
  mode: SimulationMode | string;
  requests: number;
  rps: number;
  status: SimulationStatus | string;
  created_at: string;
  updated_at: string;
  requested_by: string;
  completed_requests: number;
  intensity?: SimulationIntensity | "custom";
  duration_seconds?: number;
  concurrency?: number;
  started_at?: string | null;
  elapsed_seconds?: number | null;
  attempted_requests?: number;
  failed_requests?: number | null;
  achieved_rps?: number | null;
  error_rate?: number | null;
  stop_reason?: string | null;
  statuses: Record<string, number>;
  fault_restored: boolean | null;
  error: string | null;
}
