import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Clock,
  Cpu,
  FileText,
  FlaskConical,
  GitCommitHorizontal,
  History,
  Info,
  Loader2,
  Lock,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Sparkles,
  XCircle,
} from "lucide-react";
import type {
  DataProvenance,
  EvidenceBlock,
  EvidenceMetrics,
  HypothesisAssessment,
  MeasurementWindow,
  OperatorPermissionRole,
  SandboxResult,
  WatcherEvaluationEntry,
} from "../types/frostwatch";
import {
  formatDelta,
  formatMs,
  formatNumber,
  formatPercent,
  formatRemainingUntil,
  formatSeconds,
  formatUtcTime,
  isCacheEstimate,
  isRateEstimate,
  labelActionType,
  labelIncidentType,
  severityClasses,
  stateClasses,
} from "../utils/formatters";

interface IncidentDetailProps {
  entry: WatcherEvaluationEntry | null;
  provenance: DataProvenance;
  liveHasToken: boolean;
  operatorRole: OperatorPermissionRole | null;
  liveApplyEnabled: boolean | null;
  workloadPaused: boolean | null;
  sessionExpired: boolean;
  decisionBusy: boolean;
  decisionPendingAction?: "approve" | "reject" | null;
  decisionError: string | null;
  decisionNotice?: string | null;
  onOperatorDecision: (
    incidentId: string,
    proposalDigest: string,
    decision: "approve" | "reject"
  ) => Promise<void>;
}

const ASSESSMENT_STYLE: Record<
  HypothesisAssessment,
  { badge: string; icon: React.ReactNode }
> = {
  supported: {
    badge: "border-emerald-200 bg-emerald-50 text-emerald-800",
    icon: <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />,
  },
  possible: {
    badge: "border-amber-200 bg-amber-50 text-amber-800",
    icon: <Info className="h-3.5 w-3.5 text-amber-700" />,
  },
  contradicted: {
    badge: "border-rose-200 bg-rose-50 text-rose-800",
    icon: <XCircle className="h-3.5 w-3.5 text-rose-700" />,
  },
};

const SANDBOX_STATUS_STYLE: Record<string, string> = {
  supported: "border-emerald-200 bg-emerald-50 text-emerald-800",
  rejected: "border-red-200 bg-red-50 text-red-800",
  insufficient_evidence: "border-amber-200 bg-amber-50 text-amber-900",
  observe: "border-slate-200 bg-slate-100 text-slate-700",
};

const EVIDENCE_METRIC_ROWS: Array<{
  key: keyof EvidenceMetrics;
  label: string;
  format: "count" | "ms" | "pct" | "s";
}> = [
  { key: "requests", label: "Requests", format: "count" },
  { key: "share_of_app", label: "Share of App Traffic", format: "pct" },
  { key: "peak_requests_in_one_second", label: "Peak Requests / 1s", format: "count" },
  { key: "app_p95_ms", label: "App Latency (p95)", format: "ms" },
  { key: "dependency_p95_ms", label: "Dependency Latency (p95)", format: "ms" },
  { key: "dependency_errors", label: "Dependency Errors", format: "count" },
  { key: "error_5xx_rate", label: "App 5xx Rate", format: "pct" },
  { key: "login_failures", label: "Login Failures", format: "count" },
  { key: "login_failure_rate", label: "Login Failure Rate", format: "pct" },
  { key: "distinct_clients", label: "Distinct Pseudonymous Clients", format: "count" },
  { key: "client_coverage", label: "Client Coverage", format: "pct" },
  { key: "top_client_share", label: "Top Client Share", format: "pct" },
  { key: "median_session_interval_s", label: "Median Session Interval", format: "s" },
  {
    key: "requests_from_failed_login_clients",
    label: "Reqs from Failed-Login Clients",
    format: "count",
  },
  { key: "cart_adds", label: "Cart Additions", format: "count" },
  { key: "checkouts", label: "Completed Checkouts", format: "count" },
  { key: "waf_requests", label: "WAF Requests (Independent)", format: "count" },
  { key: "waf_terminated", label: "WAF Terminations", format: "count" },
];

function formatMetricCell(
  val: number | null | undefined,
  kind: "count" | "ms" | "pct" | "s"
): string {
  if (val === null || val === undefined) return "—";
  switch (kind) {
    case "ms":
      return formatMs(val);
    case "pct":
      return formatPercent(val);
    case "s":
      return formatSeconds(val);
    case "count":
      return formatNumber(val);
  }
}

function renderSandboxDetails(sandbox: SandboxResult) {
  const est = sandbox.estimate;
  const obs = sandbox.cache_observation;

  return (
    <div className="mt-3 space-y-2.5 border-t border-slate-200/80 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
            <FlaskConical className="h-3.5 w-3.5" />
            Sandbox ({sandbox.method})
          </span>
          <span
            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
              SANDBOX_STATUS_STYLE[sandbox.status] || "border-slate-200 bg-slate-100 text-slate-700"
            }`}
          >
            {sandbox.status}
          </span>
          <span className="font-mono text-[10px] text-slate-600">{sandbox.reason}</span>
        </div>
        <span className="font-mono text-[10px] text-slate-500">
          samples={sandbox.coverage.sample_n} / obs={sandbox.coverage.observed_requests}
          {sandbox.coverage.rate_key_source ? ` · key=${sandbox.coverage.rate_key_source}` : ""}
        </span>
      </div>

      {isRateEstimate(est) && (
        <div className="grid grid-cols-2 gap-2 rounded border border-slate-200 bg-white p-2.5 text-[11px] sm:grid-cols-4">
          <div>
            <div className="text-slate-500">Suspicious Reduced</div>
            <div className="font-mono font-semibold text-slate-900">
              {est.suspicious_proxy_reduced}/{est.suspicious_proxy_n} (
              {formatPercent(est.suspicious_proxy_reduction_fraction)})
            </div>
          </div>
          <div>
            <div className="text-slate-500">Scoped Legit Collateral</div>
            <div
              className={`font-mono font-semibold ${
                (est.scoped_legitimate_proxy_disruption_fraction ?? 0) >= 0.03
                  ? "text-red-700"
                  : "text-emerald-700"
              }`}
            >
              {est.legitimate_proxy_disrupted}/{est.scoped_legitimate_proxy_n ?? est.legitimate_proxy_n} (
              {formatPercent(
                est.scoped_legitimate_proxy_disruption_fraction ??
                  est.legitimate_proxy_disruption_fraction
              )}
              )
            </div>
          </div>
          <div>
            <div className="text-slate-500">Total Legit / Unknown</div>
            <div className="font-mono text-slate-800">
              {est.legitimate_proxy_n} legit · {est.unknown_affected}/{est.unknown_n} unk
            </div>
          </div>
          <div>
            <div className="text-slate-500">Would Limit Total</div>
            <div className="font-mono font-semibold text-slate-900">{est.would_limit_total}</div>
          </div>
        </div>
      )}

      {isCacheEstimate(est) && (
        <div className="grid grid-cols-2 gap-2 rounded border border-slate-200 bg-white p-2.5 text-[11px] sm:grid-cols-3">
          <div>
            <div className="text-slate-500">Live Reads Avoidable</div>
            <div className="font-mono font-semibold text-slate-900">
              {est.potential_live_dependency_reads_avoided_in_sample}/{est.catalog_read_sample_n}
            </div>
          </div>
          <div>
            <div className="text-slate-500">Observed Dep p95</div>
            <div className="font-mono font-semibold text-amber-800">
              {formatMs(est.observed_dependency_p95_ms)}
            </div>
          </div>
          <div>
            <div className="text-slate-500">Baseline Dep p95</div>
            <div className="font-mono text-slate-700">
              {formatMs(est.baseline_dependency_p95_ms)}
            </div>
          </div>
        </div>
      )}

      {obs && (
        <div className="rounded border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono text-[10px] text-slate-700">
          cache_probe: source={obs.source} · served_cache={String(obs.served_cached_read)} ·
          fresh_for_ttl={String(obs.fresh_for_candidate_ttl)} · age=
          {obs.snapshot_age_seconds !== null ? `${obs.snapshot_age_seconds.toFixed(1)}s` : "—"} /
          max={obs.max_age_seconds}s · read_ms={formatMs(obs.observed_read_ms)}
        </div>
      )}
    </div>
  );
}

function renderMeasurementRow(
  label: string,
  beforeVal: string,
  afterVal: string,
  highlight?: "good" | "bad" | "neutral"
) {
  return (
    <tr key={label} className="hover:bg-slate-50">
      <td className="px-3 py-1.5 font-medium text-slate-700">{label}</td>
      <td className="px-3 py-1.5 text-right font-mono text-[11px] text-slate-700">{beforeVal}</td>
      <td
        className={`px-3 py-1.5 text-right font-mono text-[11px] font-semibold ${
          highlight === "good"
            ? "text-emerald-700"
            : highlight === "bad"
              ? "text-red-700"
              : "text-slate-900"
        }`}
      >
        {afterVal}
      </td>
    </tr>
  );
}

function describeMeasurementSource(m: MeasurementWindow | null | undefined): string {
  if (!m) return "—";
  return m.source === "owned_cloudwatch"
    ? "OWNED CLOUDWATCH"
    : `ISOLATED (${m.source.toUpperCase()})`;
}

export const IncidentDetail: React.FC<IncidentDetailProps> = ({
  entry,
  provenance,
  liveHasToken,
  operatorRole,
  liveApplyEnabled,
  workloadPaused,
  sessionExpired,
  decisionBusy,
  decisionPendingAction = null,
  decisionError,
  decisionNotice = null,
  onOperatorDecision,
}) => {
  const [activeBlockId, setActiveBlockId] = useState<string>("traffic");
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  if (!entry) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
        {provenance === "live_api"
          ? "No live incidents currently recorded for this workload. Live GET polling never invokes probes or Bedrock calls."
          : "Select an evaluation or incident from the queue to inspect details."}
      </div>
    );
  }

  const inc = entry.incident;

  if (!inc) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-4">
          <div>
            <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-slate-700">
              {entry.source_label}
            </span>
            <h2 className="mt-2 text-lg font-semibold text-slate-900">
              {entry.scenario ? `Scenario "${entry.scenario}"` : "Watcher Evaluation"} — Normal Baseline
            </h2>
          </div>
          <span className="rounded border border-emerald-200 bg-emerald-50 px-3 py-1 font-mono text-xs font-semibold uppercase text-emerald-800">
            decision: {entry.decision}
          </span>
        </div>

        <div className="mt-4 space-y-3 text-xs leading-relaxed text-slate-600">
          <p>
            Deterministic Watcher evaluated{" "}
            <strong className="font-mono text-slate-900">{entry.requests ?? "—"}</strong> requests
            against the preceding 5-minute median baseline and detected zero threshold breaches.
          </p>
          <p>
            Per <span className="font-mono">docs/INCIDENT_CONTRACT.md</span>, normal and
            insufficient-evidence decisions do not open an incident object and invoke zero Bedrock
            model calls.
          </p>
        </div>
      </div>
    );
  }

  const activeBlock: EvidenceBlock =
    inc.evidence.find((b) => b.id === activeBlockId) || inc.evidence[0];

  const sandboxByAction = new Map<string, SandboxResult>(
    (inc.sandbox_results ?? []).map((s) => [s.action_id, s])
  );

  const selectedProposal = inc.selected_action
    ? inc.proposed_actions.find((a) => a.action_id === inc.selected_action) ?? null
    : null;

  const isLiveMode = entry.provenance === "live_api";
  const isOperator = operatorRole === "operator";
  const remainingApproval = formatRemainingUntil(inc.approval?.expires_at, nowMs);
  const digestConsistent =
    !inc.policy?.proposal_digest ||
    !inc.approval?.proposal_digest ||
    inc.policy.proposal_digest === inc.approval.proposal_digest;
  const baseDecisionEligible =
    isLiveMode &&
    !sessionExpired &&
    liveHasToken &&
    isOperator &&
    inc.state === "PENDING_APPROVAL" &&
    inc.approval?.status === "pending" &&
    Boolean(inc.approval?.proposal_digest) &&
    digestConsistent &&
    !remainingApproval.expired;

  const canApproveLive =
    baseDecisionEligible &&
    liveApplyEnabled === true &&
    workloadPaused !== true &&
    inc.policy?.allowed !== false;
  const canRejectLive = baseDecisionEligible;

  let decisionRestrictionNote: string;
  if (!isLiveMode) {
    decisionRestrictionNote =
      "Read-only fixture/mock view: approvals never mutate or fake success outside an authenticated Live Operator API.";
  } else if (sessionExpired) {
    decisionRestrictionNote =
      "Cognito session expired — re-authenticate before submitting an operator decision.";
  } else if (!liveHasToken) {
    decisionRestrictionNote =
      "Provide an authenticated Cognito access token in Sign In / Live API to submit decisions.";
  } else if (!isOperator) {
    decisionRestrictionNote =
      "Read-only Cognito permissions ('readers' group): approve, reject, and pause require the 'operators' group.";
  } else if (inc.state !== "PENDING_APPROVAL" || inc.approval?.status !== "pending") {
    decisionRestrictionNote =
      "Decision buttons activate only for PENDING_APPROVAL incidents with an unexpired pending digest.";
  } else if (!digestConsistent) {
    decisionRestrictionNote =
      "Digest mismatch between policy evaluation and approval record — controls locked (fail closed).";
  } else if (remainingApproval.expired) {
    decisionRestrictionNote =
      "Approval window has elapsed; refresh live state to confirm expiry.";
  } else if (liveApplyEnabled !== true) {
    decisionRestrictionNote =
      "Approve disabled: backend reports live_apply_enabled=false (409 live_apply_disabled). Operators may still reject pending candidates (zero writes).";
  } else if (workloadPaused === true) {
    decisionRestrictionNote =
      "Approve disabled while workload pause is active (409 workload_paused). Operators may still reject pending candidates (zero writes).";
  } else {
    decisionRestrictionNote =
      "Sends { proposal_digest } to POST /incidents/{id}/approve or /reject with Bearer access token.";
  }

  const beforeM = inc.verification?.before_after?.before ?? null;
  const afterM = inc.verification?.before_after?.after ?? null;

  const provenanceLabel =
    entry.provenance === "live_api"
      ? "LIVE API INCIDENT"
      : entry.provenance === "mock_lifecycle_replay"
        ? "ISOLATED MOCK REPLAY (NOT LIVE AWS)"
        : entry.provenance === "imported_file"
          ? "IMPORTED ARTIFACT"
          : "SAVED FIXTURE";

  const lifecycleSteps = [
    {
      key: "INVESTIGATION",
      label: "Investigation",
      status: "completed" as const,
      detail: `${inc.watcher_signals.length} signal(s) · ${
        inc.analysis_source === "bedrock"
          ? `Bedrock (${inc.model_usage.model_calls} calls)`
          : `Rules fallback${inc.analysis_error ? ` (${inc.analysis_error})` : ""}`
      }`,
      time: formatUtcTime(inc.opened_at),
    },
    {
      key: "SAFETY_EVAL",
      label: "Safety Evaluation",
      status:
        inc.policy || (inc.sandbox_results ?? []).length > 0
          ? ("completed" as const)
          : inc.state === "OBSERVED"
            ? ("completed" as const)
            : ("upcoming" as const),
      detail: inc.policy
        ? `sandbox=${(inc.sandbox_results ?? []).length} · cedar=${inc.policy.decision}${
            inc.policy.reasons.length ? ` (${inc.policy.reasons.join(", ")})` : ""
          }`
        : `${inc.proposed_actions.length} candidate(s) · ${(inc.sandbox_results ?? []).length} sandbox check(s)`,
      time: formatUtcTime(inc.observation_window.end),
    },
    {
      key: "APPROVAL",
      label: "Approval",
      status: inc.approval
        ? inc.approval.status === "pending"
          ? ("active" as const)
          : ("completed" as const)
        : ("upcoming" as const),
      detail: inc.approval
        ? `status=${inc.approval.status}${
            inc.approval.decided_by ? ` · by ${inc.approval.decided_by.slice(0, 10)}…` : ""
          }`
        : inc.state === "OBSERVED"
          ? "Not required (observe only)"
          : "Awaiting operator decision",
      time: inc.approval?.decided_at
        ? formatUtcTime(inc.approval.decided_at)
        : inc.approval?.expires_at
          ? `exp ${formatUtcTime(inc.approval.expires_at).slice(11, 20)}`
          : "—",
    },
    {
      key: "MITIGATION",
      label: "Mitigation",
      status: inc.execution
        ? inc.state === "APPLYING"
          ? ("active" as const)
          : ("completed" as const)
        : ("upcoming" as const),
      detail: inc.execution
        ? `exec=${inc.execution.status} · snapshot=${String(
            inc.execution.rollback_snapshot_available
          )}`
        : "Zero mitigation writes",
      time: inc.execution?.applied_actions?.[0]?.applied_at
        ? formatUtcTime(inc.execution.applied_actions[0].applied_at)
        : "—",
    },
    {
      key: "VERIFICATION",
      label: "Verification",
      status: inc.verification
        ? inc.state === "VERIFYING" || inc.verification.status === "waiting"
          ? ("active" as const)
          : ("completed" as const)
        : ("upcoming" as const),
      detail: inc.verification
        ? `status=${inc.verification.status}${
            inc.verification.summary ? ` · ${inc.verification.summary}` : ""
          }`
        : "Awaiting post-apply window",
      time: inc.verification?.verified_at
        ? formatUtcTime(inc.verification.verified_at)
        : "—",
    },
    {
      key: inc.state === "NEEDS_REVIEW" ? "NEEDS_REVIEW" : "ROLLBACK",
      label: inc.state === "NEEDS_REVIEW" ? "Rollback (Review)" : "Rollback",
      status: inc.rollback
        ? inc.rollback.status === "pending"
          ? ("active" as const)
          : ("completed" as const)
        : inc.state === "ROLLED_BACK"
          ? ("completed" as const)
          : ("upcoming" as const),
      detail: inc.rollback
        ? `rollback=${inc.rollback.status} (${inc.rollback.reason})`
        : `state=${inc.state}`,
      time: inc.rollback?.verified_at
        ? formatUtcTime(inc.rollback.verified_at)
        : inc.rollback?.started_at
          ? formatUtcTime(inc.rollback.started_at)
          : "—",
    },
  ];

  const wafUnavailable = inc.coverage?.waf?.available === false;

  return (
    <div className="space-y-4">
      {/* High-priority NEEDS_REVIEW Escalation Banner */}
      {inc.state === "NEEDS_REVIEW" && (
        <div
          role="alert"
          className="rounded-lg border-2 border-red-400 bg-red-50 p-4 text-red-950 shadow-sm"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-700" />
            <div>
              <h3 className="text-sm font-bold uppercase tracking-wide text-red-900">
                NEEDS_REVIEW — Manual Operator Intervention Required
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-red-900">
                {inc.incident_report?.summary ||
                  "Rollback could not confirm restoration of the owned target configuration."}
                {inc.rollback?.reason ? ` Trigger: ${inc.rollback.reason}.` : ""}
                {inc.rollback?.error ? ` Target error: ${inc.rollback.error}.` : ""}
              </p>
              <p className="mt-1.5 font-mono text-[11px] text-red-800">
                Workload reservation and private rollback snapshot remain locked until verified and
                cleared by an operator.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* 1. Incident Summary & Analysis Provenance */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                  entry.provenance === "mock_lifecycle_replay"
                    ? "border-fuchsia-300 bg-fuchsia-50 text-fuchsia-900"
                    : entry.provenance === "live_api"
                      ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                      : "border-slate-200 bg-slate-100 text-slate-700"
                }`}
              >
                {provenanceLabel}
              </span>
              {entry.suite && (
                <span className="rounded border border-slate-300 bg-white px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                  suite: {entry.suite}
                </span>
              )}
              {entry.scenario && (
                <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-white">
                  scenario: {entry.scenario}
                </span>
              )}
              <span
                className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${stateClasses(
                  inc.state
                )}`}
              >
                {inc.state}
              </span>
              <span
                className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${severityClasses(
                  inc.severity
                )}`}
              >
                severity: {inc.severity}
              </span>
            </div>

            <h2 className="mt-2.5 text-lg font-semibold text-slate-900">
              {labelIncidentType(inc.primary_type)}
            </h2>
            <p className="mt-0.5 font-mono text-[11px] text-slate-500">
              incident_id={inc.incident_id} · workload={inc.workload_id} · schema_v
              {inc.schema_version}
            </p>
          </div>

          <div className="min-w-[180px] rounded-md border border-slate-200 bg-slate-50 p-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-600">Confidence</span>
              <span className="font-mono font-semibold text-slate-900">
                {formatPercent(inc.confidence, 0)}
              </span>
            </div>
            <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-200">
              <div
                className="h-full rounded-full bg-slate-800 transition-all"
                style={{ width: `${Math.max(0, Math.min(100, inc.confidence * 100))}%` }}
              />
            </div>
            <p className="mt-1 text-[10px] text-slate-500">Uncalibrated heuristic / LLM score</p>
          </div>
        </div>

        <div className="mt-4 rounded-md border border-slate-200 bg-slate-50/70 p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <FileText className="h-3.5 w-3.5" />
            Analyst Assessment Summary (Plain Text)
          </div>
          <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
            {inc.summary}
          </p>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-md border border-slate-200 p-3 text-xs">
            <div className="font-semibold text-slate-700">Observation &amp; Baseline Windows</div>
            <dl className="mt-2 space-y-1 font-mono text-[11px]">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Obs:</dt>
                <dd className="text-slate-800">
                  {formatUtcTime(inc.observation_window.start).slice(11, 19)}–
                  {formatUtcTime(inc.observation_window.end).slice(11, 20)}
                </dd>
              </div>
              {inc.latest_observation && inc.latest_observation.window.end !== inc.observation_window.end && (
                <div className="flex justify-between gap-2">
                  <dt className="text-slate-500">Latest {inc.latest_observation.settled ? "settled" : "provisional"}:</dt>
                  <dd className="text-slate-800">{formatUtcTime(inc.latest_observation.window.end)}</dd>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Baseline:</dt>
                <dd className="text-slate-800">
                  {formatUtcTime(inc.baseline_window.start).slice(11, 19)}–
                  {formatUtcTime(inc.baseline_window.end).slice(11, 20)}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Opened:</dt>
                <dd className="text-slate-800">{formatUtcTime(inc.opened_at)}</dd>
              </div>
            </dl>
          </div>

          <div className="rounded-md border border-slate-200 p-3 text-xs">
            <div className="font-semibold text-slate-700">Deterministic Watcher Signals</div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {inc.watcher_signals.map((sig) => (
                <span
                  key={sig}
                  className="rounded border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-medium text-slate-800"
                >
                  {sig}
                </span>
              ))}
            </div>
            <p className="mt-2 text-[11px] text-slate-500">
              Initial rules:{" "}
              <span className="font-mono text-slate-700">
                {inc.initial_hypotheses.join(", ") || "none"}
              </span>
            </p>
          </div>

          <div className="rounded-md border border-slate-200 p-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-700">Analysis Provenance</span>
              {inc.analysis_source === "bedrock" ? (
                <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                  <Sparkles className="h-3 w-3" />
                  bedrock
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                  <Cpu className="h-3 w-3" />
                  rules fallback
                </span>
              )}
            </div>
            <dl className="mt-2 space-y-1 font-mono text-[11px]">
              <div className="flex justify-between">
                <dt className="text-slate-500">Model:</dt>
                <dd className="text-slate-800">{inc.model_usage.model_id || "—"}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Calls / Reads:</dt>
                <dd className="text-slate-800">
                  {inc.model_usage.model_calls} / {inc.model_usage.evidence_reads ?? 0}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Tokens (in/out):</dt>
                <dd className="text-slate-800">
                  {formatNumber(inc.model_usage.inputTokens)} /{" "}
                  {formatNumber(inc.model_usage.outputTokens)}
                </dd>
              </div>
            </dl>
            {inc.analysis_error && (
              <p className="mt-1.5 rounded bg-amber-50 px-2 py-1 font-mono text-[10px] text-amber-900">
                Fallback reason: {inc.analysis_error}
              </p>
            )}
          </div>
        </div>
      </section>

      {/* 2. Policy Gate, Exact Mitigation Awaiting Approval & Operator Decision */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
          <div className="flex items-center gap-2">
            {inc.policy?.allowed ? (
              <ShieldCheck className="h-4 w-4 text-emerald-700" />
            ) : inc.policy ? (
              <ShieldX className="h-4 w-4 text-red-700" />
            ) : (
              <Lock className="h-4 w-4 text-slate-500" />
            )}
            <h3 className="text-sm font-semibold text-slate-900">
              Cedar Policy Gate &amp; Operator Approval
            </h3>
          </div>
          <span className="font-mono text-[10px] text-slate-500">
            {inc.policy?.cedar_policy_version
              ? `cedar_version=${inc.policy.cedar_policy_version.slice(0, 14)}…`
              : "Cedar response policy"}
          </span>
        </div>

        {!inc.policy && !inc.approval ? (
          <div className="mt-3 rounded-md border border-dashed border-slate-300 bg-slate-50 p-4 text-xs text-slate-600">
            No policy evaluation or approval envelope recorded on this incident yet (investigation-only
            artifact; awaiting response worker).
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Policy Decision + Exact Selected Mitigation */}
            <div className="space-y-3 rounded-md border border-slate-200 bg-slate-50/50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-800">Policy Evaluation</span>
                <span
                  className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                    inc.policy?.allowed
                      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                      : "border-red-200 bg-red-50 text-red-800"
                  }`}
                >
                  {inc.policy?.decision ?? "UNKNOWN"} (allowed={String(Boolean(inc.policy?.allowed))})
                </span>
              </div>

              {inc.policy && inc.policy.reasons.length > 0 && (
                <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900">
                  <strong>Denial Reason(s):</strong>{" "}
                  <span className="font-mono">{inc.policy.reasons.join(", ")}</span>
                </div>
              )}

              {selectedProposal && (
                <div className="rounded border border-slate-200 bg-white p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Exact Selected Mitigation
                    </span>
                    <span className="font-mono text-[10px] text-slate-600">
                      {labelActionType(selectedProposal.type)}
                    </span>
                  </div>
                  <dl className="mt-2 space-y-1 font-mono text-[11px]">
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">action_id:</dt>
                      <dd className="text-slate-900">{selectedProposal.action_id}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">target_ref / scope:</dt>
                      <dd className="text-slate-900">
                        {selectedProposal.target_ref} / {selectedProposal.route_group ?? "none"}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">ttl / reversible:</dt>
                      <dd className="text-slate-900">
                        {selectedProposal.ttl_seconds}s / {String(selectedProposal.reversible)}
                      </dd>
                    </div>
                    <div className="pt-1">
                      <dt className="text-slate-500">parameters:</dt>
                      <dd className="mt-0.5 rounded bg-slate-100 px-2 py-1 text-slate-900">
                        {JSON.stringify(selectedProposal.parameters)}
                      </dd>
                    </div>
                  </dl>
                </div>
              )}

              {inc.policy?.proposal_digest && (
                <p className="break-all font-mono text-[10px] text-slate-500">
                  proposal_digest: {inc.policy.proposal_digest}
                </p>
              )}
            </div>

            {/* Approval Envelope & Operator Decision Controls */}
            <div className="flex flex-col justify-between space-y-3 rounded-md border border-slate-200 bg-slate-50/50 p-4">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800">Approval Status</span>
                  {inc.approval ? (
                    <span
                      className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                        inc.approval.status === "approved"
                          ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                          : inc.approval.status === "pending" && !remainingApproval.expired
                            ? "border-amber-300 bg-amber-50 text-amber-900"
                            : inc.approval.status === "expired" || remainingApproval.expired
                              ? "border-stone-300 bg-stone-200 text-stone-800"
                              : "border-red-200 bg-red-50 text-red-800"
                      }`}
                    >
                      {inc.approval.status === "pending" && remainingApproval.expired
                        ? "EXPIRED (WINDOW ELAPSED)"
                        : inc.approval.status}
                    </span>
                  ) : (
                    <span className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-[10px] text-slate-600">
                      NOT ISSUED (FORBID)
                    </span>
                  )}
                </div>

                {inc.approval && (
                  <dl className="mt-3 space-y-1.5 font-mono text-[11px]">
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">expires_at:</dt>
                      <dd className="text-slate-800">{formatUtcTime(inc.approval.expires_at)}</dd>
                    </div>
                    {inc.approval.status === "pending" && (
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500">window:</dt>
                        <dd
                          className={
                            remainingApproval.expired
                              ? "font-semibold text-red-700"
                              : "font-semibold text-amber-800"
                          }
                        >
                          {remainingApproval.label}
                        </dd>
                      </div>
                    )}
                    {inc.approval.decided_by && (
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500">decided_by:</dt>
                        <dd className="text-slate-800">{inc.approval.decided_by}</dd>
                      </div>
                    )}
                    {inc.approval.decided_at && (
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500">decided_at:</dt>
                        <dd className="text-slate-800">{formatUtcTime(inc.approval.decided_at)}</dd>
                      </div>
                    )}
                  </dl>
                )}
              </div>

              {decisionError && (
                <div
                  role="alert"
                  className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
                >
                  {decisionError}
                </div>
              )}

              {decisionNotice && !decisionError && (
                <div
                  role="status"
                  className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900"
                >
                  {decisionNotice}
                </div>
              )}

              <div className="space-y-2 border-t border-slate-200 pt-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!canApproveLive || decisionBusy}
                    onClick={() =>
                      inc.approval?.proposal_digest &&
                      void onOperatorDecision(
                        inc.incident_id,
                        inc.approval.proposal_digest,
                        "approve"
                      )
                    }
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md bg-emerald-700 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                  >
                    {decisionBusy && decisionPendingAction === "approve" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      !canApproveLive && <Lock className="h-3.5 w-3.5" />
                    )}
                    {decisionBusy && decisionPendingAction === "approve"
                      ? "Approving..."
                      : "Approve Exact Action"}
                  </button>
                  <button
                    type="button"
                    disabled={!canRejectLive || decisionBusy}
                    onClick={() =>
                      inc.approval?.proposal_digest &&
                      void onOperatorDecision(
                        inc.incident_id,
                        inc.approval.proposal_digest,
                        "reject"
                      )
                    }
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md border border-red-300 bg-white px-3 py-2 text-xs font-semibold text-red-800 transition-colors hover:bg-red-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400"
                  >
                    {decisionBusy && decisionPendingAction === "reject" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      !canRejectLive && <Lock className="h-3.5 w-3.5" />
                    )}
                    {decisionBusy && decisionPendingAction === "reject" ? "Rejecting..." : "Reject"}
                  </button>
                </div>

                <p className="text-[11px] text-slate-500">{decisionRestrictionNote}</p>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* 3. Execution, Before-and-After Workload Metrics, Recovery & Rollback */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
          <div className="flex items-center gap-2">
            <RotateCcw className="h-4 w-4 text-slate-700" />
            <h3 className="text-sm font-semibold text-slate-900">
              Execution Status, Before/After Metrics &amp; Rollback Verification
            </h3>
          </div>
          <span className="font-mono text-[10px] text-slate-500">
            {beforeM ? `measurement_source=${describeMeasurementSource(beforeM)}` : "No execution recorded"}
          </span>
        </div>

        {!inc.execution && !inc.verification && !inc.rollback ? (
          <div className="mt-3 rounded-md border border-dashed border-slate-300 bg-slate-50 p-4 text-xs text-slate-600">
            No target mutation has been applied for this incident. Execution, measured before/after
            comparison, and rollback evidence populate once an approved action executes.
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            {/* Execution + Verification + Rollback Summary Strip */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {/* Execution Card */}
              <div className="rounded-md border border-slate-200 p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-800">Execution Status</span>
                  <span className="rounded border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-slate-800">
                    {inc.execution?.status ?? "not_started"}
                  </span>
                </div>
                {inc.execution ? (
                  <dl className="mt-2.5 space-y-1 font-mono text-[11px]">
                    <div className="flex justify-between">
                      <dt className="text-slate-500">Rollback snapshot:</dt>
                      <dd className="text-slate-800">
                        {String(inc.execution.rollback_snapshot_available)}
                      </dd>
                    </div>
                    {inc.execution.error && (
                      <div className="rounded bg-red-50 px-2 py-1 text-red-800">
                        error={inc.execution.error}
                      </div>
                    )}
                    {inc.execution.applied_actions.map((act) => (
                      <div
                        key={act.action_id}
                        className="mt-2 space-y-0.5 rounded border border-slate-200 bg-slate-50 p-2 text-[10px]"
                      >
                        <div className="font-semibold text-slate-800">{act.action_id}</div>
                        <div className="text-slate-600">applied: {formatUtcTime(act.applied_at)}</div>
                        <div className="text-slate-600">ttl exp: {formatUtcTime(act.expires_at)}</div>
                        <div className="text-slate-500">snap: {act.snapshot_id.slice(0, 14)}…</div>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="mt-2 text-slate-500">No execution writes submitted.</p>
                )}
              </div>

              {/* Verification Card */}
              <div className="rounded-md border border-slate-200 p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-800">Recovery Verification</span>
                  <span
                    className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                      inc.verification?.status === "recovered"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                        : inc.verification?.status === "regression" ||
                            inc.verification?.status === "failed"
                          ? "border-red-200 bg-red-50 text-red-800"
                          : "border-indigo-200 bg-indigo-50 text-indigo-800"
                    }`}
                  >
                    {inc.verification?.status ?? "pending"}
                  </span>
                </div>
                {inc.verification ? (
                  <dl className="mt-2.5 space-y-1 font-mono text-[11px]">
                    <div className="flex justify-between">
                      <dt className="text-slate-500">Summary:</dt>
                      <dd className="text-right text-slate-800">
                        {inc.verification.summary || "—"}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-slate-500">Verified at:</dt>
                      <dd className="text-slate-800">
                        {formatUtcTime(inc.verification.verified_at)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-slate-500">Rollback triggered:</dt>
                      <dd className="text-slate-800">
                        {String(Boolean(inc.verification.rollback_triggered))}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-slate-500">Rollback verified:</dt>
                      <dd className="text-slate-800">
                        {String(Boolean(inc.verification.rollback_verified))}
                      </dd>
                    </div>
                  </dl>
                ) : (
                  <p className="mt-2 text-slate-500">Waiting for verification window.</p>
                )}
              </div>

              {/* Rollback Card */}
              <div className="rounded-md border border-slate-200 p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-800">Rollback State</span>
                  <span
                    className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                      inc.rollback?.status === "restored"
                        ? "border-indigo-200 bg-indigo-50 text-indigo-800"
                        : inc.rollback?.status === "failed"
                          ? "border-red-300 bg-red-100 text-red-900"
                          : inc.rollback?.status === "pending"
                            ? "border-amber-200 bg-amber-50 text-amber-900"
                            : "border-slate-200 bg-slate-100 text-slate-600"
                    }`}
                  >
                    {inc.rollback?.status ?? "not_triggered"}
                  </span>
                </div>
                {inc.rollback ? (
                  <dl className="mt-2.5 space-y-1 font-mono text-[11px]">
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Reason:</dt>
                      <dd className="text-right text-slate-800">{inc.rollback.reason}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-slate-500">Started:</dt>
                      <dd className="text-slate-800">{formatUtcTime(inc.rollback.started_at)}</dd>
                    </div>
                    {inc.rollback.confirm_after && (
                      <div className="flex justify-between">
                        <dt className="text-slate-500">Confirm after:</dt>
                        <dd className="text-slate-800">
                          {formatUtcTime(inc.rollback.confirm_after)}
                        </dd>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <dt className="text-slate-500">Verified at:</dt>
                      <dd className="text-slate-800">{formatUtcTime(inc.rollback.verified_at)}</dd>
                    </div>
                    {inc.rollback.error && (
                      <div className="rounded bg-red-50 px-2 py-1 text-red-800">
                        error={inc.rollback.error}
                      </div>
                    )}
                  </dl>
                ) : (
                  <p className="mt-2 text-slate-500">
                    No rollback required or triggered for this window.
                  </p>
                )}
              </div>
            </div>

            {/* Before-and-After Workload Metrics Comparison */}
            {beforeM && (
              <div className="overflow-x-auto rounded-md border border-slate-200">
                <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-3 py-2">
                        Before / After Measurement ({beforeM.scope || "scoped"})
                      </th>
                      <th className="px-3 py-2 text-right">
                        Before ({formatUtcTime(beforeM.start).slice(11, 16)}–
                        {formatUtcTime(beforeM.end).slice(11, 16)})
                      </th>
                      <th className="px-3 py-2 text-right">
                        {afterM
                          ? `After (${formatUtcTime(afterM.start).slice(11, 16)}–${formatUtcTime(afterM.end).slice(11, 16)})`
                          : "After (Waiting)"}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {renderMeasurementRow(
                      "Measurement Source",
                      describeMeasurementSource(beforeM),
                      afterM ? describeMeasurementSource(afterM) : "Awaiting post-apply window"
                    )}
                    {renderMeasurementRow(
                      "Scoped Requests / App Total",
                      `${beforeM.scoped_requests} / ${beforeM.app_requests}`,
                      afterM ? `${afterM.scoped_requests} / ${afterM.app_requests}` : "—"
                    )}
                    {renderMeasurementRow(
                      "Suspicious App Requests",
                      formatNumber(beforeM.suspicious_requests),
                      afterM ? formatNumber(afterM.suspicious_requests) : "—",
                      afterM &&
                        beforeM.suspicious_requests !== null &&
                        afterM.suspicious_requests !== null &&
                        afterM.suspicious_requests < beforeM.suspicious_requests
                        ? "good"
                        : "neutral"
                    )}
                    {renderMeasurementRow(
                      "Owned WAF Rule Blocks",
                      formatNumber(beforeM.owned_rule_blocks),
                      afterM ? formatNumber(afterM.owned_rule_blocks) : "—",
                      afterM && afterM.owned_rule_blocks > 0 ? "good" : "neutral"
                    )}
                    {renderMeasurementRow(
                      "Fresh Cached Reads",
                      formatNumber(beforeM.cached_reads),
                      afterM ? formatNumber(afterM.cached_reads) : "—",
                      afterM && afterM.cached_reads >= 5 ? "good" : "neutral"
                    )}
                    {renderMeasurementRow(
                      "Scoped Latency (p95)",
                      formatMs(beforeM.scoped_p95_ms),
                      afterM ? formatMs(afterM.scoped_p95_ms) : "—",
                      afterM &&
                        beforeM.scoped_p95_ms !== null &&
                        afterM.scoped_p95_ms !== null &&
                        afterM.scoped_p95_ms < beforeM.scoped_p95_ms
                        ? "good"
                        : "neutral"
                    )}
                    {renderMeasurementRow(
                      "App 5xx Errors",
                      formatNumber(beforeM.app_5xx),
                      afterM ? formatNumber(afterM.app_5xx) : "—",
                      afterM && afterM.app_5xx > beforeM.app_5xx ? "bad" : "neutral"
                    )}
                    {renderMeasurementRow(
                      "Controlled Shopper Probes (OK / Total)",
                      `${beforeM.successful_shopper_probes} / ${beforeM.shopper_probes}`,
                      afterM
                        ? `${afterM.successful_shopper_probes} / ${afterM.shopper_probes}`
                        : "—",
                      afterM
                        ? afterM.successful_shopper_probes === afterM.shopper_probes &&
                          afterM.shopper_probes >= 3
                          ? "good"
                          : "bad"
                        : "neutral"
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 4. Proposed Mitigation Candidates & Sandbox Effectiveness / Collateral */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-slate-700" />
            <h3 className="text-sm font-semibold text-slate-900">
              Proposed Mitigation Candidates &amp; Sandbox Replay Estimates
            </h3>
          </div>
          <span className="rounded border border-amber-300 bg-amber-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-900">
            {(inc.sandbox_results ?? []).length > 0
              ? "COUNTERFACTUAL PREDICTIONS — SEPARATE FROM EXECUTION"
              : "DRAFT PROPOSALS ONLY"}
          </span>
        </div>

        <div className="mt-3 space-y-3">
          {inc.proposed_actions.map((action) => {
            const isChange = action.type !== "observe";
            const isSelected = inc.selected_action === action.action_id;
            const sandbox = sandboxByAction.get(action.action_id);
            return (
              <div
                key={action.action_id}
                className={`rounded-md border p-4 ${
                  isSelected
                    ? "border-slate-900 bg-slate-50/70"
                    : isChange
                      ? "border-amber-200 bg-amber-50/30"
                      : "border-slate-200 bg-slate-50/40"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-900">
                        {labelActionType(action.type)}
                      </span>
                      {isSelected && (
                        <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white">
                          SELECTED
                        </span>
                      )}
                      <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                        scope={action.route_group || "none"}
                      </span>
                      <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                        ttl={action.ttl_seconds}s
                      </span>
                      <span className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                        reversible={String(action.reversible)}
                      </span>
                    </div>
                    <p className="mt-0.5 font-mono text-[10px] text-slate-500">
                      action_id={action.action_id} · target_ref={action.target_ref}
                    </p>
                  </div>

                  <span
                    className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      action.requires_approval
                        ? "border-amber-300 bg-amber-100 text-amber-900"
                        : "border-slate-200 bg-white text-slate-600"
                    }`}
                  >
                    {action.requires_approval ? "REQUIRES APPROVAL" : "NO-OP / OBSERVE"}
                  </span>
                </div>

                <div className="mt-3 grid grid-cols-1 gap-3 text-xs md:grid-cols-2">
                  <div>
                    <span className="text-[11px] font-semibold text-slate-600">Rationale:</span>
                    <p className="mt-0.5 text-slate-800">{action.rationale}</p>
                  </div>
                  <div>
                    <span className="text-[11px] font-semibold text-slate-600">Expected Signal:</span>
                    <p className="mt-0.5 text-slate-800">{action.expected_signal}</p>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-2 text-[11px]">
                  <div className="font-mono text-slate-700">
                    parameters:{" "}
                    <span className="rounded bg-white px-1.5 py-0.5 text-slate-900">
                      {JSON.stringify(action.parameters)}
                    </span>
                  </div>
                  <div className="font-mono text-slate-500">
                    refs: {action.evidence_refs.join(", ")}
                  </div>
                </div>

                {sandbox && renderSandboxDetails(sandbox)}
              </div>
            );
          })}
        </div>
      </section>

      {/* 5. Competing Hypotheses */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">
            Competing Hypotheses &amp; Evidence Attribution
          </h3>
          <span className="font-mono text-[11px] text-slate-500">
            evidence_refs: {inc.evidence_refs.join(", ")}
          </span>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
          {inc.hypotheses.map((hyp) => {
            const style = ASSESSMENT_STYLE[hyp.assessment];
            return (
              <div
                key={hyp.type}
                className="flex flex-col justify-between rounded-md border border-slate-200 bg-slate-50/40 p-3.5"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900">
                      {labelIncidentType(hyp.type)}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${style.badge}`}
                    >
                      {style.icon}
                      {hyp.assessment}
                    </span>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-slate-700">{hyp.reason}</p>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-200/70 pt-2">
                  <span className="text-[10px] font-medium text-slate-500">Cites:</span>
                  {hyp.evidence_refs.map((refId) => (
                    <button
                      key={refId}
                      type="button"
                      onClick={() => setActiveBlockId(refId)}
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold transition-colors ${
                        activeBlockId === refId
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-300 bg-white text-slate-700 hover:border-slate-500"
                      }`}
                    >
                      {refId}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 6. Supporting Numeric Evidence Matrix */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Supporting Evidence Matrix (Current Minute vs 5-Min Median Baseline)
            </h3>
            <p className="text-[11px] text-slate-500">
              Watcher aggregates and available WAF evidence. The investigation may retrieve selected metrics.
            </p>
          </div>

          <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-xs">
            {inc.evidence.map((block) => (
              <button
                key={block.id}
                type="button"
                onClick={() => setActiveBlockId(block.id)}
                className={`rounded px-3 py-1 font-mono text-[11px] font-semibold transition-colors ${
                  activeBlock?.id === block.id
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {block.id}
              </button>
            ))}
          </div>
        </div>

        <div
          className={`mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-[11px] ${
            wafUnavailable || inc.coverage?.app?.truncated
              ? "border-amber-200 bg-amber-50 text-amber-950"
              : "border-slate-200 bg-slate-50 text-slate-700"
          }`}
        >
          <div className="flex items-center gap-2">
            {wafUnavailable || inc.coverage?.app?.truncated ? (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
            )}
            <span>
              <strong>Coverage:</strong> source=
              <span className="font-mono">{inc.coverage?.source || "cloudwatch"}</span> · WAF{" "}
              <span className="font-mono">
                {wafUnavailable ? "unavailable (offline fixture)" : "available"}
              </span>{" "}
              · joined=<span className="font-mono">{inc.coverage?.joined_app_waf ?? 0}</span> ·
              unmatched_app=
              <span className="font-mono">{inc.coverage?.app_without_waf_match ?? 0}</span>
            </span>
          </div>
          <span className="font-mono">
            truncated={String(Boolean(inc.coverage?.app?.truncated))} · late_events=
            {String(Boolean(inc.coverage?.late_events_possible))} · missing_id=
            {inc.coverage?.app_missing_request_id ?? 0}
          </span>
        </div>

        {activeBlock && (
          <div className="mt-3 overflow-x-auto rounded-md border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-3 py-2">Metric ({activeBlock.id})</th>
                  <th className="px-3 py-2 text-right">Current (1m)</th>
                  <th className="px-3 py-2 text-right">Baseline (5m median)</th>
                  <th className="px-3 py-2 text-right">Delta</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {EVIDENCE_METRIC_ROWS.map((row) => {
                  const cur = activeBlock.metrics.current[row.key];
                  const base = activeBlock.metrics.baseline[row.key];
                  const delta = formatDelta(cur, base, row.format);
                  return (
                    <tr key={row.key} className="hover:bg-slate-50">
                      <td className="px-3 py-1.5 font-medium text-slate-700">{row.label}</td>
                      <td className="px-3 py-1.5 text-right font-mono text-[11px] font-semibold text-slate-900">
                        {formatMetricCell(cur, row.format)}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono text-[11px] text-slate-500">
                        {formatMetricCell(base, row.format)}
                      </td>
                      <td
                        className={`px-3 py-1.5 text-right font-mono text-[11px] ${
                          delta.direction === "up"
                            ? "font-semibold text-amber-800"
                            : delta.direction === "down"
                              ? "text-sky-800"
                              : "text-slate-400"
                        }`}
                      >
                        {delta.label}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 7. Incident Lifecycle Timeline, Audit Events & Deterministic Report */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-center gap-2">
          <GitCommitHorizontal className="h-4 w-4 text-slate-700" />
          <h3 className="text-sm font-semibold text-slate-900">
            Incident Lifecycle Timeline, Audit Log &amp; Deterministic Report
          </h3>
        </div>

        <ol className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {lifecycleSteps.map((step, idx) => (
            <li
              key={step.key}
              className={`relative rounded-md border p-3 ${
                step.key === "NEEDS_REVIEW"
                  ? "border-red-300 bg-red-50"
                  : step.status === "active"
                    ? "border-amber-300 bg-amber-50/60"
                    : step.status === "completed"
                      ? "border-emerald-200 bg-emerald-50/40"
                      : "border-dashed border-slate-300 bg-slate-50/50"
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="font-mono text-[10px] font-semibold text-slate-500">
                  0{idx + 1} · {step.key}
                </span>
                {step.key === "NEEDS_REVIEW" ? (
                  <AlertTriangle className="h-3.5 w-3.5 text-red-700" />
                ) : step.status === "active" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-700" />
                ) : step.status === "completed" ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />
                ) : (
                  <Clock className="h-3.5 w-3.5 text-slate-400" />
                )}
              </div>
              <p className="mt-1 text-xs font-semibold text-slate-900">{step.label}</p>
              <p className="mt-1 text-[11px] leading-snug text-slate-600">{step.detail}</p>
              <p className="mt-2 font-mono text-[10px] text-slate-500">{step.time}</p>
            </li>
          ))}
        </ol>

        {inc.incident_report && (
          <div className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-900">
                Deterministic Incident Report
              </span>
              <span className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                state={inc.incident_report.state}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-slate-800">{inc.incident_report.summary}</p>
            <p className="mt-1 font-mono text-[10px] text-slate-500">
              action_id={inc.incident_report.action_id ?? "—"} · verification=
              {inc.incident_report.verification?.status ?? "—"} · rollback=
              {inc.incident_report.rollback?.status ?? "—"}
            </p>
          </div>
        )}

        {inc.audit_events && inc.audit_events.length > 0 && (
          <div className="mt-4 rounded-md border border-slate-200 bg-white">
            <div className="flex items-center gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-800">
              <History className="h-3.5 w-3.5 text-slate-600" />
              Audit Timeline ({inc.audit_events.length} transitions)
            </div>
            <ul className="divide-y divide-slate-100">
              {inc.audit_events.map((ev, i) => (
                <li
                  key={`${ev.timestamp}-${i}`}
                  className="flex flex-wrap items-center gap-2 px-3 py-2 font-mono text-[11px] text-slate-700"
                >
                  <ChevronRight className="h-3 w-3 shrink-0 text-slate-400" />
                  <span className="text-slate-500">{formatUtcTime(ev.timestamp)}</span>
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${stateClasses(
                      ev.state
                    )}`}
                  >
                    {ev.state}
                  </span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
                    actor={ev.actor}
                  </span>
                  <span className="font-sans text-xs text-slate-800">{ev.message}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
};
