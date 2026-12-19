import React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  GlobeLock,
  Info,
  Layers,
  Lock,
  ShieldAlert,
  Snowflake,
} from "lucide-react";
import type {
  AuthSession,
  DataProvenance,
  TelemetryCapture,
  WatcherEvaluationEntry,
  WorkloadConfig,
} from "../types/frostwatch";
import {
  deriveSnowLevel,
  formatMs,
  formatNumber,
  formatPercent,
  formatUtcTime,
} from "../utils/formatters";

interface WorkloadOverviewProps {
  workload: WorkloadConfig;
  telemetry: TelemetryCapture | null;
  evaluations: WatcherEvaluationEntry[];
  provenance: DataProvenance;
  authSession: AuthSession | null;
  liveApplyEnabled: boolean | null;
  paused: boolean | null;
  sessionExpired: boolean;
}

export const WorkloadOverview: React.FC<WorkloadOverviewProps> = ({
  workload,
  telemetry,
  evaluations,
  provenance,
  authSession,
  liveApplyEnabled,
  paused,
  sessionExpired,
}) => {
  const snow = deriveSnowLevel(evaluations);
  const summary = telemetry?.summary;
  const coverage = summary?.coverage;

  const isLiveApi = provenance === "live_api";
  const telemetryTag = isLiveApi ? "LIVE API" : "CAPTURED AWS SNAPSHOT";

  const anomalyCount = evaluations.filter(
    (e) => e.decision === "anomaly" || e.decision === "duplicate"
  ).length;
  const attentionCount = evaluations.filter(
    (e) =>
      e.incident &&
      ["PENDING_APPROVAL", "APPLYING", "VERIFYING", "ROLLING_BACK", "NEEDS_REVIEW"].includes(
        e.incident.state
      )
  ).length;
  const bedrockCount = evaluations.filter(
    (e) => e.incident?.analysis_source === "bedrock"
  ).length;
  const rulesCount = evaluations.filter(
    (e) => e.incident?.analysis_source === "rules"
  ).length;

  return (
    <section aria-label="Workload health overview" className="space-y-3">
      {provenance === "mock_lifecycle_replay" && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-fuchsia-300 bg-fuchsia-50 px-4 py-2.5 text-xs text-fuchsia-950">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-fuchsia-700" />
            <span>
              <strong>Isolated Mock Harness Replay:</strong> Incident lifecycle states below were
              produced locally by <span className="font-mono">frostwatch.response.Response</span>{" "}
              against mocked WAFv2/DynamoDB adapters — <strong>not</strong> live AWS execution.
              Telemetry KPIs below show the static captured AWS snapshot.
            </span>
          </div>
        </div>
      )}

      {(isLiveApi || sessionExpired) && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-xs ${
            sessionExpired
              ? "border-red-300 bg-red-50 text-red-950"
              : liveApplyEnabled
                ? "border-amber-300 bg-amber-50 text-amber-950"
                : "border-emerald-200 bg-emerald-50/70 text-emerald-950"
          }`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Lock className="h-4 w-4 shrink-0" />
            <span>
              <strong>
                Backend <span className="font-mono">live_apply_enabled</span>:{" "}
                {liveApplyEnabled === null
                  ? "unknown"
                  : liveApplyEnabled
                    ? "TRUE (Live Execution Active)"
                    : "FALSE (Live Mitigations Disabled)"}
              </strong>
              {" · "}
              {liveApplyEnabled
                ? "Approvals with an authorized Cognito operator token submit asynchronous response execution."
                : "Safe read-only enforcement mode: backend rejects approvals with 409 live_apply_disabled."}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
            <span className="rounded border border-current/20 bg-white/80 px-2 py-0.5">
              paused={paused === null ? "—" : String(paused)}
            </span>
            {authSession && (
              <span className="rounded border border-current/20 bg-white/80 px-2 py-0.5">
                group={authSession.groups.join(",") || "none"} (
                {authSession.role === "operator"
                  ? "operators"
                  : authSession.role === "reader"
                    ? "read-only"
                    : "no access"}
                )
              </span>
            )}
          </div>
        </div>
      )}

      {isLiveApi && !telemetry && (
        <div className="flex items-center gap-2 rounded-lg border border-sky-200 bg-sky-50 px-4 py-2.5 text-xs text-sky-950">
          <Info className="h-4 w-4 shrink-0 text-sky-700" />
          <span>
            Live telemetry is awaiting the first persisted capture from the scheduled Watcher (
            <span className="font-mono">telemetry: null</span>). API reads never invoke live probes
            or Bedrock calls.
          </span>
        </div>
      )}

      {/* Registered Workload Posture Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-slate-600" />
            <span className="text-xs font-semibold text-slate-900">
              Registered Workload: <span className="font-mono">{workload.workload_id}</span>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
            <span className="font-medium text-slate-500">Routes:</span>
            {Object.entries(workload.routes).map(([group, path]) => (
              <span
                key={group}
                className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-700"
              >
                {group}:{path}
              </span>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
            <span className="font-medium text-slate-500">Allowed Scopes:</span>
            {workload.allowed_mitigation_scopes.map((scope) => (
              <span
                key={scope}
                className="rounded border border-teal-200 bg-teal-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-teal-800"
              >
                {scope}
              </span>
            ))}
            <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
              fallback:{workload.fallback_capability}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${snow.badgeClass}`}
            title={snow.detail}
          >
            <Snowflake className="h-3.5 w-3.5" />
            Posture: {snow.level}
          </span>
        </div>
      </div>

      {/* 5-Card Operational KPI Grid */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Traffic &amp; Edge Join
            </span>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-slate-600">
              {telemetryTag}
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900">
              {summary ? formatNumber(summary.observed_requests) : "—"}
            </span>
            <span className="text-xs text-slate-500">observed reqs</span>
          </div>
          <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-slate-100 pt-2 text-[11px]">
            <div className="flex justify-between">
              <dt className="text-slate-500">App / WAF</dt>
              <dd className="font-mono font-medium text-slate-800">
                {summary ? `${summary.app_requests} / ${summary.waf_requests}` : "—"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Joined</dt>
              <dd className="font-mono font-medium text-slate-800">
                {coverage ? `${coverage.joined_app_waf ?? 0}/${summary?.app_requests ?? 0}` : "—"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">WAF Block</dt>
              <dd className="font-mono font-medium text-slate-800">
                {summary ? formatNumber(summary.waf_terminated) : "—"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Clients</dt>
              <dd className="font-mono font-medium text-slate-800">
                {summary ? formatNumber(summary.distinct_app_clients) : "—"}
              </dd>
            </div>
          </dl>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Latency (p95)
            </span>
            <Clock className="h-3.5 w-3.5 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900">
              {summary ? formatMs(summary.app_p95_ms) : "—"}
            </span>
            <span className="text-xs text-slate-500">app p95</span>
          </div>
          <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-slate-100 pt-2 text-[11px]">
            <div className="flex justify-between">
              <dt className="text-slate-500">Dep p95</dt>
              <dd className="font-mono font-medium text-slate-800">
                {summary ? formatMs(summary.dependency_p95_ms) : "—"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Samples</dt>
              <dd className="font-mono font-medium text-slate-800">
                {summary ? `n=${summary.app_latency_n}` : "—"}
              </dd>
            </div>
            <div className="col-span-2 flex justify-between">
              <dt className="text-slate-500">Dep obs / errors</dt>
              <dd className="font-mono font-medium text-slate-800">
                {summary
                  ? `n=${summary.dependency_latency_n} / ${summary.dependency_errors} err`
                  : "—"}
              </dd>
            </div>
          </dl>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Errors &amp; Funnel
            </span>
            <GlobeLock className="h-3.5 w-3.5 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900">
              {summary ? formatPercent(summary.app_error_rate) : "—"}
            </span>
            <span className="text-xs text-slate-500">5xx rate</span>
          </div>
          <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-slate-100 pt-2 text-[11px]">
            <div className="flex justify-between">
              <dt className="text-slate-500">4xx / 5xx</dt>
              <dd className="font-mono font-medium text-slate-800">
                {summary ? `${summary.app_4xx} / ${summary.app_5xx}` : "—"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Login Fails</dt>
              <dd className="font-mono font-medium text-slate-800">
                {summary ? formatNumber(summary.login_failures) : "—"}
              </dd>
            </div>
            <div className="col-span-2 flex justify-between">
              <dt className="text-slate-500">Cart / Checkout</dt>
              <dd className="font-mono font-medium text-slate-800">
                {summary ? `${summary.cart_added} adds / ${summary.checkout_completed} orders` : "—"}
              </dd>
            </div>
          </dl>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Incident Queue
            </span>
            <ShieldAlert className="h-3.5 w-3.5 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900">
              {anomalyCount}
            </span>
            <span className="text-xs text-slate-500">
              incidents ({attentionCount} active/gated)
            </span>
          </div>
          <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-slate-100 pt-2 text-[11px]">
            <div className="flex justify-between">
              <dt className="text-slate-500">Total Rows</dt>
              <dd className="font-mono font-medium text-slate-800">{evaluations.length}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Bedrock</dt>
              <dd className="font-mono font-medium text-emerald-700">{bedrockCount}</dd>
            </div>
            <div className="col-span-2 flex items-center justify-between">
              <dt className="flex items-center gap-1 text-slate-500">
                <Cpu className="h-3 w-3" /> Rules Fallback
              </dt>
              <dd className="font-mono font-medium text-amber-700">{rulesCount}</dd>
            </div>
          </dl>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Source Coverage
            </span>
            {coverage?.app?.truncated || coverage?.waf?.truncated ? (
              <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
            )}
          </div>
          <div className="mt-2 text-xs font-medium text-slate-800">
            {summary
              ? `${formatUtcTime(summary.window_start).slice(11, 16)}–${formatUtcTime(summary.window_end).slice(11, 20)}`
              : "No telemetry capture loaded"}
          </div>
          <dl className="mt-2.5 space-y-1 border-t border-slate-100 pt-2 text-[11px]">
            <div className="flex justify-between">
              <dt className="text-slate-500">Truncated (App/WAF)</dt>
              <dd className="font-mono font-medium text-slate-800">
                {coverage
                  ? `${Boolean(coverage.app?.truncated)} / ${Boolean(coverage.waf?.truncated)}`
                  : "—"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Missing Req ID</dt>
              <dd className="font-mono font-medium text-slate-800">
                {coverage
                  ? `app=${coverage.app_missing_request_id ?? 0}, waf=${coverage.waf_missing_request_id ?? 0}`
                  : "—"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Late events</dt>
              <dd className="font-mono font-medium text-slate-800">
                {coverage ? (coverage.late_events_possible ? "possible" : "no") : "—"}
              </dd>
            </div>
          </dl>
        </div>
      </div>
    </section>
  );
};
