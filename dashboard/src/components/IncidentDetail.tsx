import React, { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Clock,
  Cpu,
  FileText,
  FlaskConical,
  GitCommitHorizontal,
  Info,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  XCircle,
} from "lucide-react";
import type {
  EvidenceBlock,
  EvidenceMetrics,
  HypothesisAssessment,
  WatcherEvaluationEntry,
} from "../types/frostwatch";
import {
  formatDelta,
  formatMs,
  formatNumber,
  formatPercent,
  formatSeconds,
  formatUtcTime,
  labelActionType,
  labelIncidentType,
  severityClasses,
  stateClasses,
} from "../utils/formatters";

interface IncidentDetailProps {
  entry: WatcherEvaluationEntry | null;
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

export const IncidentDetail: React.FC<IncidentDetailProps> = ({ entry }) => {
  const [activeBlockId, setActiveBlockId] = useState<string>("traffic");

  if (!entry) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
        Select an evaluation or incident from the queue to inspect details.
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
            <strong className="font-mono text-slate-900">
              {entry.requests ?? "—"}
            </strong>{" "}
            requests against the preceding 5-minute median baseline and detected zero threshold breaches.
          </p>
          <p>
            Per <span className="font-mono">docs/INCIDENT_CONTRACT.md</span>, normal and
            insufficient-evidence decisions do not open an incident object and invoke zero Bedrock model calls.
          </p>
        </div>
      </div>
    );
  }

  const activeBlock: EvidenceBlock =
    inc.evidence.find((b) => b.id === activeBlockId) || inc.evidence[0];

  const lifecycleSteps = [
    {
      key: "DETECTED",
      label: "Detected (Watcher)",
      status: "completed" as const,
      detail: `${inc.watcher_signals.length} signal(s): ${inc.watcher_signals.join(", ") || "none"}`,
      time: formatUtcTime(inc.observation_window.end),
    },
    {
      key: "INVESTIGATING",
      label: "Investigated (Analyst)",
      status: "completed" as const,
      detail:
        inc.analysis_source === "bedrock"
          ? `Bedrock (${inc.model_usage.model_id || "model"}) · ${inc.model_usage.model_calls} calls`
          : `Rules fallback${inc.analysis_error ? ` (${inc.analysis_error})` : ""}`,
      time: formatUtcTime(inc.opened_at),
    },
    {
      key: inc.state === "OBSERVED" ? "OBSERVED" : "PLANNED",
      label: inc.state === "OBSERVED" ? "Observed (No Change Draft)" : "Planned (Draft Candidates)",
      status: "completed" as const,
      detail: `${inc.proposed_actions.length} candidate(s) recorded`,
      time: formatUtcTime(inc.opened_at),
    },
    {
      key: "VALIDATING",
      label: "Sandbox Replay (P1.8)",
      status: inc.validation ? ("completed" as const) : ("upcoming" as const),
      detail: inc.validation
        ? `Sampled ${inc.validation.sample_count ?? "—"} requests`
        : "Pending P1.8 replay & cache freshness probe",
      time: inc.validation?.evaluated_at ? formatUtcTime(inc.validation.evaluated_at) : "Upcoming",
    },
    {
      key: "PENDING_APPROVAL",
      label: "Policy & Approval (P1.9 / P1.12)",
      status: inc.approval?.decided_at ? ("completed" as const) : ("upcoming" as const),
      detail: inc.policy?.decision
        ? `Policy: ${inc.policy.decision}`
        : "Pending Cedar policy gate & human decision",
      time: inc.approval?.decided_at ? formatUtcTime(inc.approval.decided_at) : "Upcoming",
    },
    {
      key: "VERIFYING",
      label: "Apply & Verify (P1.10 / P1.11)",
      status: inc.verification?.verified_at ? ("completed" as const) : ("upcoming" as const),
      detail: inc.verification?.summary || "Pending Responder & post-apply recovery check",
      time: inc.verification?.verified_at ? formatUtcTime(inc.verification.verified_at) : "Upcoming",
    },
  ];

  const wafUnavailable = inc.coverage?.waf?.available === false;

  return (
    <div className="space-y-4">
      {/* 1. Incident Summary & Analysis Provenance */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-slate-700">
                {entry.provenance === "live_api" ? "LIVE API INCIDENT" : "SAVED FIXTURE"}
              </span>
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
              incident_id={inc.incident_id} · workload={inc.workload_id} · schema_v{inc.schema_version}
            </p>
          </div>

          {/* Uncalibrated Confidence Meter */}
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
            <p className="mt-1 text-[10px] text-slate-500">
              Uncalibrated heuristic / LLM score
            </p>
          </div>
        </div>

        {/* Plain-text Summary */}
        <div className="mt-4 rounded-md border border-slate-200 bg-slate-50/70 p-3.5">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <FileText className="h-3.5 w-3.5" />
            Analyst Assessment Summary (Plain Text)
          </div>
          <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
            {inc.summary}
          </p>
        </div>

        {/* Windows, Signals & Model Usage Grid */}
        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-md border border-slate-200 p-3 text-xs">
            <div className="font-semibold text-slate-700">Observation &amp; Baseline Windows</div>
            <dl className="mt-2 space-y-1 font-mono text-[11px]">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Obs:</dt>
                <dd className="text-slate-800">
                  {formatUtcTime(inc.observation_window.start).slice(11, 19)}–{formatUtcTime(inc.observation_window.end).slice(11, 20)}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Baseline:</dt>
                <dd className="text-slate-800">
                  {formatUtcTime(inc.baseline_window.start).slice(11, 19)}–{formatUtcTime(inc.baseline_window.end).slice(11, 20)}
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
                  {formatNumber(inc.model_usage.inputTokens)} / {formatNumber(inc.model_usage.outputTokens)}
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

      {/* 2. Competing Hypotheses */}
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

      {/* 3. Supporting Numeric Evidence & Coverage Integrity */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Supporting Evidence Matrix (Current Minute vs 5-Min Median Baseline)
            </h3>
            <p className="text-[11px] text-slate-500">
              Metrics match the sanitized projection read by Strands/Bedrock. Null values render as “—”.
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

        {/* Coverage Banner */}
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
              unmatched_app=<span className="font-mono">{inc.coverage?.app_without_waf_match ?? 0}</span>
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

      {/* 4. Proposed Mitigation Actions (Drafts) */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-slate-700" />
            <h3 className="text-sm font-semibold text-slate-900">
              Proposed Mitigation Candidates
            </h3>
          </div>
          <span className="rounded border border-amber-300 bg-amber-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-900">
            DRAFT PROPOSALS ONLY — NOT EXECUTED
          </span>
        </div>

        <div className="mt-3 space-y-2.5">
          {inc.proposed_actions.map((action) => {
            const isChange = action.type !== "observe";
            return (
              <div
                key={action.action_id}
                className={`rounded-md border p-4 ${
                  isChange
                    ? "border-amber-200 bg-amber-50/30"
                    : "border-slate-200 bg-slate-50/50"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-900">
                        {labelActionType(action.type)}
                      </span>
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
              </div>
            );
          })}
        </div>
      </section>

      {/* 5. Incident Lifecycle Timeline */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-center gap-2">
          <GitCommitHorizontal className="h-4 w-4 text-slate-700" />
          <h3 className="text-sm font-semibold text-slate-900">
            Incident Lifecycle Timeline
          </h3>
        </div>

        <ol className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {lifecycleSteps.map((step, idx) => (
            <li
              key={step.key}
              className={`relative rounded-md border p-3 ${
                step.status === "completed"
                  ? "border-emerald-200 bg-emerald-50/40"
                  : "border-dashed border-slate-300 bg-slate-50/50"
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="font-mono text-[10px] font-semibold text-slate-500">
                  0{idx + 1} · {step.key}
                </span>
                {step.status === "completed" ? (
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

        {inc.audit_events && inc.audit_events.length > 0 && (
          <div className="mt-4 rounded-md border border-slate-200 bg-slate-50 p-3">
            <h4 className="text-xs font-semibold text-slate-800">Audit Events</h4>
            <ul className="mt-2 space-y-1 font-mono text-[11px] text-slate-700">
              {inc.audit_events.map((ev, i) => (
                <li key={`${ev.timestamp}-${i}`} className="flex items-center gap-2">
                  <ChevronRight className="h-3 w-3 text-slate-400" />
                  <span>{formatUtcTime(ev.timestamp)}</span>
                  <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-semibold">
                    {ev.state}
                  </span>
                  <span>{ev.message}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* 6. Upcoming / Extensible P1.8–P1.12 Pipeline Slots */}
      <section className="rounded-lg border border-dashed border-slate-300 bg-slate-50/70 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FlaskConical className="h-4 w-4 text-slate-700" />
            <h3 className="text-sm font-semibold text-slate-900">
              Sandbox Validation, Policy Gate, Approval &amp; Recovery Verification
            </h3>
          </div>
          <span className="rounded border border-slate-300 bg-white px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
            EXTENSIBLE P1.8–P1.12 CONTRACT SLOTS
          </span>
        </div>

        <p className="mt-1 text-xs text-slate-600">
          Per <span className="font-mono">docs/INCIDENT_CONTRACT.md</span> and{" "}
          <span className="font-mono">docs/STATUS.md</span>, sandbox impact estimates, Cedar policy
          evaluations, approval workflows, execution snapshots, and recovery checks arrive in P1.8–P1.12.
          Panels below populate automatically from additive fields without fabricating offline estimates.
        </p>

        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
          {/* P1.8 Sandbox Replay & Cache Probe */}
          <div className="rounded-md border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900">
                1. Sandbox Replay &amp; Cache Probe
              </span>
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                {inc.validation ? "POPULATED" : "P1.8 PENDING"}
              </span>
            </div>
            {inc.validation ? (
              <div className="mt-2.5 space-y-2 text-xs">
                <p className="font-mono text-[11px] text-slate-700">
                  status={inc.validation.status || "evaluated"} · samples={inc.validation.sample_count ?? "—"}
                </p>
                {inc.validation.candidate_comparisons?.map((cmp) => (
                  <div key={cmp.action_id} className="rounded border border-slate-200 bg-slate-50 p-2 font-mono text-[11px]">
                    <div className="font-semibold text-slate-800">{cmp.action_id}</div>
                    <div className="text-slate-600">
                      verdict={cmp.verdict} · legit_impact={cmp.estimated_legit_impact_pct ?? "—"}% ·
                      restricted={cmp.suspicious_restricted_pct ?? "—"}%
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <ul className="mt-2.5 space-y-1 text-[11px] text-slate-500">
                <li>• Timestamped sample replay (<span className="font-mono">sample_count</span>)</li>
                <li>• Estimated genuine shopper collateral (<span className="font-mono">estimated_legit_impact_pct</span>)</li>
                <li>• Suspicious traffic restricted &amp; uncertainty / coverage</li>
                <li>• DB cache freshness &amp; fallback probe (<span className="font-mono">cache_freshness_ok</span>)</li>
              </ul>
            )}
          </div>

          {/* P1.9 Policy & Human Approval */}
          <div className="rounded-md border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900">
                2. Cedar Policy &amp; Operator Approval
              </span>
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                {inc.policy || inc.approval ? "POPULATED" : "P1.9 / P1.12 PENDING"}
              </span>
            </div>
            {inc.policy || inc.approval ? (
              <div className="mt-2.5 space-y-1.5 font-mono text-[11px] text-slate-700">
                <div>policy_decision={inc.policy?.decision ?? "—"}</div>
                <div>proposal_digest={inc.policy?.proposal_digest ?? inc.approval?.proposal_digest ?? "—"}</div>
                <div>approval_status={inc.approval?.status ?? "pending"}</div>
              </div>
            ) : (
              <div className="mt-2.5 space-y-2.5">
                <ul className="space-y-1 text-[11px] text-slate-500">
                  <li>• Cedar deny-by-default check (<span className="font-mono">&lt;3%</span> impact gate)</li>
                  <li>• Immutable <span className="font-mono">proposal_digest</span> &amp; expiry binding</li>
                </ul>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded border border-slate-200 bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold text-slate-400 cursor-not-allowed"
                    title="Approval callback endpoints are part of P1.12 Step Functions orchestration"
                  >
                    <Lock className="h-3 w-3" />
                    Approve (P1.12)
                  </button>
                  <button
                    type="button"
                    disabled
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded border border-slate-200 bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold text-slate-400 cursor-not-allowed"
                    title="Reject callback endpoints are part of P1.12 Step Functions orchestration"
                  >
                    <Lock className="h-3 w-3" />
                    Reject (P1.12)
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* P1.10-P1.11 Execution & Recovery Verification */}
          <div className="rounded-md border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900">
                3. Execution &amp; Recovery Verification
              </span>
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                {inc.execution || inc.verification ? "POPULATED" : "P1.10 / P1.11 PENDING"}
              </span>
            </div>
            {inc.execution || inc.verification ? (
              <div className="mt-2.5 space-y-1.5 font-mono text-[11px] text-slate-700">
                <div className="flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" />
                  exec={inc.execution?.status ?? "—"} · verify={inc.verification?.status ?? "—"}
                </div>
                <div>rollback_triggered={String(Boolean(inc.verification?.rollback_triggered))}</div>
                <div>rollback_verified={String(Boolean(inc.verification?.rollback_verified))}</div>
                {inc.verification?.summary && <p className="font-sans text-xs">{inc.verification.summary}</p>}
              </div>
            ) : (
              <ul className="mt-2.5 space-y-1 text-[11px] text-slate-500">
                <li>• WAF ACL / App Config write status &amp; lock-token snapshot</li>
                <li>• Before/after window latency, error, and 403 block counts</li>
                <li>• Genuine session probe &amp; automatic rollback verification</li>
              </ul>
            )}
          </div>
        </div>
      </section>
    </div>
  );
};
