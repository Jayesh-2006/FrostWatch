import React from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  GlobeLock,
  Info,
  Layers,
  Lock,
  Radar,
  Shield,
  ShieldAlert,
  Snowflake,
} from "lucide-react";
import type {
  ActiveMitigationSummary,
  AuthSession,
  CurrentIncidentSummary,
  IncidentTotals,
  DataProvenance,
  TelemetryCapture,
  WatcherEvaluationEntry,
  WatcherStatus,
  WorkloadConfig,
} from "../types/frostwatch";
import {
  type DerivedFreshness,
  deriveAppRates,
  deriveRequestRates,
  deriveSnowLevel,
  formatAgeSeconds,
  formatMs,
  formatNumber,
  formatPercent,
  formatRps,
  formatUtcTime,
  labelActionType,
  labelIncidentType,
  severityClasses,
  stateClasses,
} from "../utils/formatters";

interface WorkloadOverviewProps {
  workload: WorkloadConfig;
  telemetry: TelemetryCapture | null;
  watcher: WatcherStatus | null;
  freshness: DerivedFreshness;
  currentIncident: CurrentIncidentSummary | null;
  incidentTotals: IncidentTotals | null;
  activeMitigation: ActiveMitigationSummary | null;
  evaluations: WatcherEvaluationEntry[];
  provenance: DataProvenance;
  authSession: AuthSession | null;
  liveApplyEnabled: boolean | null;
  paused: boolean | null;
  sessionExpired: boolean;
  pollIntervalMs: number;
  lastError: string | null;
  onSelectIncident?: (incidentId: string) => void;
}

export const WorkloadOverview: React.FC<WorkloadOverviewProps> = ({
  workload,
  telemetry,
  watcher,
  freshness,
  currentIncident,
  incidentTotals,
  activeMitigation,
  evaluations,
  provenance,
  authSession,
  liveApplyEnabled,
  paused,
  sessionExpired,
  pollIntervalMs,
  lastError,
  onSelectIncident,
}) => {
  const snow = deriveSnowLevel(evaluations);
  const summary = telemetry?.summary ?? null;
  const coverage = summary?.coverage;
  const rates = deriveRequestRates(telemetry);
  const appRates = deriveAppRates(summary);
  const wafRules = summary?.waf_rules ?? null;

  const isLiveApi = provenance === "live_api";
  const telemetryTag = isLiveApi ? "LIVE API" : "CAPTURED SNAPSHOT";
  const hasConfirmedTrafficData = summary !== null && freshness.hasData;
  const hasObservedTraffic = summary !== null && (summary.app_requests > 0 || summary.waf_requests > 0);
  const hasObservedApp = summary !== null && summary.app_requests > 0;
  const hasObservedWaf = summary !== null && summary.waf_requests > 0;

  const anomalyCount = evaluations.filter(
    (e) => e.decision === "anomaly" || e.decision === "NEW_ANOMALY" || e.decision === "duplicate"
  ).length;
  const attentionCount = evaluations.filter(
    (e) =>
      e.incident &&
      ["PENDING_APPROVAL", "APPLYING", "VERIFYING", "ROLLING_BACK", "NEEDS_REVIEW"].includes(
        e.incident.state
      )
  ).length;
  const loadedModelCalls = evaluations.reduce(
    (total, entry) => total + (entry.incident?.model_usage?.model_calls ?? 0), 0
  );
  const rulesCount = evaluations.filter(
    (e) => e.incident?.analysis_source === "rules"
  ).length;

  const latestEvaluationIncident = (() => {
    let newest: WatcherEvaluationEntry | null = null;
    let newestTs = -Infinity;
    for (const entry of evaluations) {
      if (!entry.incident) continue;
      const parsed = Date.parse(entry.incident.opened_at);
      const ts = Number.isNaN(parsed) ? 0 : parsed;
      if (newest === null || ts > newestTs) {
        newest = entry;
        newestTs = ts;
      }
    }
    return newest;
  })();

  const latestDetectedIncident: {
    summary: CurrentIncidentSummary;
    provenance: DataProvenance;
    inEvaluations: boolean;
  } | null = (() => {
    const evalInc = latestEvaluationIncident?.incident ?? null;
    const evalTs = evalInc ? Date.parse(evalInc.opened_at) : -Infinity;
    const curTs = currentIncident?.opened_at ? Date.parse(currentIncident.opened_at) : -Infinity;

    if (currentIncident && (!evalInc || (!Number.isNaN(curTs) && curTs >= (Number.isNaN(evalTs) ? 0 : evalTs)))) {
      return {
        summary: currentIncident,
        provenance: isLiveApi ? "live_api" : provenance,
        inEvaluations: evaluations.some((e) => e.incident?.incident_id === currentIncident.incident_id),
      };
    }

    if (evalInc && latestEvaluationIncident) {
      return {
        summary: {
          incident_id: evalInc.incident_id,
          primary_type: evalInc.primary_type,
          severity: evalInc.severity,
          state: evalInc.state,
          opened_at: evalInc.opened_at,
          approval_status: evalInc.approval?.status ?? null,
          approval_expires_at: evalInc.approval?.expires_at ?? null,
        },
        provenance: isLiveApi ? "live_api" : latestEvaluationIncident.provenance,
        inEvaluations: true,
      };
    }

    return null;
  })();

  const derivedMitigation: ActiveMitigationSummary | null = isLiveApi
    ? activeMitigation
    : activeMitigation ??
      (() => {
        const inc = evaluations.find(
          (e) =>
            e.incident &&
            e.incident.execution?.applied_actions?.length &&
            ["APPLYING", "VERIFYING", "RESOLVED", "ROLLING_BACK", "NEEDS_REVIEW"].includes(
              e.incident.state
            )
        )?.incident;
        if (!inc || !inc.execution?.applied_actions?.length) return null;
        const applied = inc.execution.applied_actions[0];
        const action = inc.proposed_actions.find((a) => a.action_id === applied.action_id);
        return {
          incident_id: inc.incident_id,
          action_id: applied.action_id,
          type: action?.type ?? "unknown",
          route_group: action?.route_group ?? null,
          state: inc.state,
          applied_at: applied.applied_at,
          expires_at: applied.expires_at,
          rollback_status: inc.rollback?.status ?? null,
        };
      })();

  const cooldownExpiry = watcher?.cooldown_until ?? watcher?.cooldown_expires_at ?? null;
  const incidentSourceBadge =
    latestDetectedIncident?.provenance === "live_api"
      ? { label: "LIVE", classes: "border-emerald-200 bg-emerald-50 text-emerald-800" }
      : latestDetectedIncident?.provenance === "mock_lifecycle_replay"
        ? { label: "MOCK REPLAY", classes: "border-fuchsia-200 bg-fuchsia-50 text-fuchsia-800" }
        : latestDetectedIncident?.provenance === "imported_file"
          ? { label: "IMPORTED", classes: "border-indigo-200 bg-indigo-50 text-indigo-800" }
          : { label: "SAVED / OFFLINE", classes: "border-amber-200 bg-amber-50 text-amber-900" };

  const freshnessBadgeClass =
    freshness.status === "fresh"
      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
      : freshness.status === "delayed"
        ? "border-amber-200 bg-amber-50 text-amber-900"
        : freshness.status === "stale"
          ? "border-rose-200 bg-rose-50 text-rose-900"
          : "border-slate-200 bg-slate-100 text-slate-700";

  const watcherBadgeClass =
    watcher?.status === "healthy"
      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
      : watcher?.status === "running"
        ? "border-teal-200 bg-teal-50 text-teal-800"
        : watcher?.status === "degraded" || watcher?.status === "delayed" || watcher?.status === "paused"
          ? "border-amber-200 bg-amber-50 text-amber-900"
          : watcher?.status === "stale" || watcher?.status === "error"
            ? "border-red-200 bg-red-50 text-red-900"
            : "border-slate-200 bg-slate-100 text-slate-600";

  const permanentRuleCount = wafRules?.permanent_rules?.rule_count;
  const dynamicRuleCount = wafRules?.dynamic_rules?.rule_count;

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

      {/* Operational Status Strip: Telemetry Freshness, Watcher, Current Incident / Mitigation */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <div className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Activity className="h-3.5 w-3.5 text-slate-600" />
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                Telemetry Freshness
              </span>
              <span
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${freshnessBadgeClass}`}
              >
                {freshness.label}
              </span>
            </div>
            <p className="text-[11px] text-slate-600">{freshness.detail}</p>
            {freshness.observationDelaySeconds !== null && (
              <p className="text-[11px] text-slate-500">
                Observation delay {formatAgeSeconds(freshness.observationDelaySeconds)}
                {freshness.settlingBufferSeconds > 0 && ` · ${formatAgeSeconds(freshness.settlingBufferSeconds)} settling buffer`}
              </p>
            )}
            <p className="font-mono text-[10px] text-slate-500">
              {isLiveApi ? `poll=${Math.round(pollIntervalMs / 1000)}s` : "static snapshot"}
              {rates.windowSeconds !== null ? ` · window=${Math.round(rates.windowSeconds)}s` : ""}
              {summary ? ` · end=${formatUtcTime(summary.window_end).slice(11, 20)}` : ""}
            </p>
            {isLiveApi && telemetry?.live_preview && (
              <div className="rounded border border-sky-200 bg-sky-50 px-2 py-1 text-[11px] text-sky-950">
                <div className="font-semibold">Last 60s observed · provisional</div>
                <div className="font-mono">App {telemetry.live_preview.app_requests ?? "—"} · WAF {telemetry.live_preview.waf_requests ?? "—"}</div>
                <div>Counts update as logs arrive. A dash indicates no received events.</div>
              </div>
            )}
            {lastError && isLiveApi && (
              <p className="truncate font-mono text-[10px] text-amber-800" title={lastError}>
                Last refresh issue: {lastError} (showing last valid data)
              </p>
            )}
          </div>
        </div>

        <div className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Radar className="h-3.5 w-3.5 text-slate-600" />
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                Watcher Status
              </span>
              <span
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${watcherBadgeClass}`}
              >
                {watcher?.status ?? (isLiveApi ? "not reported" : "offline")}
              </span>
            </div>
            <p className="font-mono text-[11px] text-slate-700">
              {watcher?.last_success_at
                ? `last ok: ${formatUtcTime(watcher.last_success_at)}`
                : "last ok: unavailable on current API"}
            </p>
            <p className="font-mono text-[10px] text-slate-500">
              interval={watcher?.interval_seconds ? `${watcher.interval_seconds}s` : "15s target"} ·
              baseline=
              {watcher?.baseline_minutes_collected !== null &&
              watcher?.baseline_minutes_collected !== undefined
                ? `${watcher.baseline_minutes_collected}/${watcher.baseline_window_minutes ?? workload.window_minutes}m`
                : `${workload.window_minutes}m`}
              {watcher?.baseline_frozen && watcher?.baseline_ready !== false ? " (frozen)" : ""}
              {watcher?.last_decision ? ` · decision=${watcher.last_decision}` : ""}
            </p>
            {watcher?.baseline_ready === false && (
              <p className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] text-amber-950">
                Warming baseline · normal traffic is needed to collect five valid minutes before incident investigation.
              </p>
            )}
            {(watcher?.pending_investigations ?? []).map((pending) => (
              <div key={pending.observation_end} className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] text-amber-950">
                <div className="font-semibold">Anomaly detected · evidence settling</div>
                <div>{pending.signals.join(", ")}</div>
                <div>Investigation eligible {formatUtcTime(pending.eligible_at)}</div>
              </div>
            ))}
            {watcher?.last_decision === "cooldown" && (
              <p className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] text-amber-950">
                Cooldown active — monitoring continues every{" "}
                <span className="font-mono">{watcher.interval_seconds ?? 15}s</span>; duplicate
                investigations temporarily suppressed.
                {cooldownExpiry ? ` Expires ${formatUtcTime(cooldownExpiry)}.` : ""}
              </p>
            )}
            {watcher?.last_error && (
              <p className="truncate font-mono text-[10px] text-red-700" title={watcher.last_error}>
                err={watcher.last_error}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <ShieldAlert className="h-3.5 w-3.5 text-slate-600" />
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                  Latest Incident &amp; Active Mitigation
                </span>
              </div>
              {latestDetectedIncident && (
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase ${incidentSourceBadge.classes}`}
                >
                  {incidentSourceBadge.label}
                </span>
              )}
            </div>
            {latestDetectedIncident ? (
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${stateClasses(
                      latestDetectedIncident.summary.state
                    )}`}
                  >
                    {latestDetectedIncident.summary.state}
                  </span>
                  {(latestDetectedIncident.summary.severity === "low" ||
                    latestDetectedIncident.summary.severity === "medium" ||
                    latestDetectedIncident.summary.severity === "high") && (
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${severityClasses(
                        latestDetectedIncident.summary.severity
                      )}`}
                    >
                      {latestDetectedIncident.summary.severity}
                    </span>
                  )}
                  <span className="font-semibold text-slate-800">
                    {labelIncidentType(latestDetectedIncident.summary.primary_type)}
                  </span>
                  {onSelectIncident && latestDetectedIncident.inEvaluations && (
                    <button
                      type="button"
                      onClick={() => onSelectIncident(latestDetectedIncident.summary.incident_id)}
                      className="font-mono text-[10px] font-semibold text-teal-700 underline hover:text-teal-900"
                    >
                      View details
                    </button>
                  )}
                </div>
                <p
                  className="font-mono text-[10px] text-slate-500"
                  title={latestDetectedIncident.summary.incident_id}
                >
                  {latestDetectedIncident.summary.incident_id.slice(0, 8)}… ·{" "}
                  {formatUtcTime(latestDetectedIncident.summary.opened_at)}
                  {latestDetectedIncident.summary.state === "OBSERVED"
                    ? " · Observed only — no mitigation applied"
                    : ""}
                </p>
              </div>
            ) : (
              <p className="text-[11px] text-slate-600">
                {isLiveApi ? "No live incidents detected yet" : "No incidents in current dataset"}
              </p>
            )}
            <div className="border-t border-slate-100 pt-1 font-mono text-[10px] text-slate-500">
              <span className="font-semibold text-slate-600">Active mitigation:</span>{" "}
              {derivedMitigation
                ? `${labelActionType(derivedMitigation.type)}${
                    derivedMitigation.route_group ? ` (${derivedMitigation.route_group})` : ""
                  } · ${derivedMitigation.state}${
                    derivedMitigation.expires_at
                      ? ` · ttl ${formatUtcTime(derivedMitigation.expires_at).slice(11, 19)}Z`
                      : ""
                  }`
                : "None"}
            </div>
          </div>
        </div>
      </div>

      {/* 6-Card Operational KPI Grid (WAF and Application Metrics Clearly Separated) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {/* Card 1: Total Incoming & Rate (Deduplicated — no double counting) */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Total Incoming Requests
            </span>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-slate-600">
              {telemetryTag}
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-2.5">
            <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900">
              {hasConfirmedTrafficData || hasObservedTraffic ? formatNumber(rates.totalIncoming) : "—"}
            </span>
            <span className="font-mono text-xs font-medium text-teal-800">
              {hasConfirmedTrafficData ? formatRps(rates.incomingRateRps) : hasObservedTraffic ? "observed · incomplete" : "awaiting data"}
            </span>
          </div>
          <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-slate-100 pt-2 text-[11px]">
            <div className="flex justify-between">
              <dt className="text-slate-500">Deduplicated</dt>
              <dd className="font-mono font-medium text-slate-800">
                {rates.incomingIsDeduplicatedUnion ? "WAF∪App" : "App+Block"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Joined</dt>
              <dd className="font-mono font-medium text-slate-800">
                {coverage && hasConfirmedTrafficData
                  ? `${coverage.joined_app_waf ?? 0}/${summary?.app_requests ?? 0}`
                  : "—"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Window</dt>
              <dd className="font-mono font-medium text-slate-800">
                {rates.windowSeconds !== null ? `${Math.round(rates.windowSeconds)}s` : "—"}
                {rates.derivedFromWindow ? "*" : ""}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Clients</dt>
              <dd className="font-mono font-medium text-slate-800">
                {hasConfirmedTrafficData ? formatNumber(summary.distinct_app_clients) : "—"}
              </dd>
            </div>
          </dl>
        </div>

        {/* Card 2: WAF Edge Activity (Strictly Separate from App) */}
        <div className="rounded-lg border border-teal-200/80 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-teal-800">
              WAF Edge Activity
            </span>
            <span className="inline-flex items-center gap-1 rounded border border-teal-200 bg-teal-50 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-teal-800">
              <Shield className="h-2.5 w-2.5" /> WAF
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-2.5">
            <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900">
              {hasConfirmedTrafficData || hasObservedWaf ? formatNumber(summary.waf_requests) : "—"}
            </span>
            <span className="text-xs text-slate-500">
              edge reqs ({hasConfirmedTrafficData ? formatRps(rates.wafRateRps) : hasObservedWaf ? "observed" : "—"})
            </span>
          </div>
          <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-slate-100 pt-2 text-[11px]">
            <div className="flex justify-between">
              <dt className="text-slate-500">Allowed</dt>
              <dd className="font-mono font-semibold text-emerald-700">
                {hasConfirmedTrafficData ? formatNumber(summary.waf_allowed) : "—"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Blocked</dt>
              <dd className="font-mono font-semibold text-red-700">
                {hasConfirmedTrafficData ? formatNumber(appRates.wafBlocked) : "—"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Perm Rules</dt>
              <dd
                className="font-mono font-medium text-slate-800"
                title={
                  wafRules?.permanent_rules
                    ? `Permanent admin-managed rules: ${wafRules.permanent_rules.matched_requests ?? 0} matched, ${wafRules.permanent_rules.blocked_requests ?? 0} blocked`
                    : "Per-rule activity awaits backend waf_rules payload"
                }
              >
                {permanentRuleCount !== null && permanentRuleCount !== undefined
                  ? `${permanentRuleCount} (${wafRules?.permanent_rules?.blocked_requests ?? 0} blk)`
                  : "n/a"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Dyn Rules</dt>
              <dd
                className="font-mono font-medium text-slate-800"
                title={
                  wafRules?.dynamic_rules
                    ? `Temporary Frostwatch-managed rules: ${wafRules.dynamic_rules.matched_requests ?? 0} matched, ${wafRules.dynamic_rules.blocked_requests ?? 0} blocked`
                    : "Per-rule activity awaits backend waf_rules payload"
                }
              >
                {dynamicRuleCount !== null && dynamicRuleCount !== undefined
                  ? `${dynamicRuleCount} (${wafRules?.dynamic_rules?.blocked_requests ?? 0} blk)`
                  : "n/a"}
              </dd>
            </div>
          </dl>
        </div>

        {/* Card 3: Application Health (Strictly Separate from WAF) */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
              Application Health
            </span>
            <span className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-slate-700">
              <GlobeLock className="h-2.5 w-2.5" /> APP
            </span>
          </div>
          <div className="mt-2 flex items-baseline gap-2.5">
            <span className="font-mono text-2xl font-semibold tabular-nums text-emerald-800">
              {hasConfirmedTrafficData ? formatPercent(appRates.successRate) : "—"}
            </span>
            <span className="text-xs text-slate-500">{appRates.successLabel}</span>
          </div>
          <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-slate-100 pt-2 text-[11px]">
            <div className="flex justify-between">
              <dt className="text-slate-500">App Reqs</dt>
              <dd className="font-mono font-medium text-slate-800">
                {hasConfirmedTrafficData ? `${formatNumber(summary.app_requests)} (${formatRps(rates.appRateRps)})` : hasObservedApp ? `${formatNumber(summary.app_requests)} observed` : "—"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">5xx Rate</dt>
              <dd className="font-mono font-semibold text-slate-800">
                {hasConfirmedTrafficData ? formatPercent(appRates.error5xxRate) : "—"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">4xx / 5xx</dt>
              <dd className="font-mono font-medium text-slate-800">
                {hasConfirmedTrafficData ? `${summary.app_4xx} / ${summary.app_5xx}` : "—"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Login Fails</dt>
              <dd className="font-mono font-medium text-slate-800">
                {hasConfirmedTrafficData ? formatNumber(summary.login_failures) : "—"}
              </dd>
            </div>
            <div className="col-span-2 flex justify-between">
              <dt className="text-slate-500">Cart / Checkout</dt>
              <dd className="font-mono font-medium text-slate-800">
                {hasConfirmedTrafficData || (hasObservedApp && (summary.cart_added > 0 || summary.checkout_completed > 0))
                  ? `${summary.cart_added} adds / ${summary.checkout_completed} orders`
                  : "—"}
              </dd>
            </div>
          </dl>
        </div>

        {/* Card 4: Application & Dependency Latency */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Application Latency (p95)
            </span>
            <Clock className="h-3.5 w-3.5 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900">
              {hasConfirmedTrafficData ? formatMs(summary.app_p95_ms) : "—"}
            </span>
            <span className="text-xs text-slate-500">app p95</span>
          </div>
          <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-slate-100 pt-2 text-[11px]">
            <div className="flex justify-between">
              <dt className="text-slate-500">Dep p95</dt>
              <dd className="font-mono font-medium text-slate-800">
                {hasConfirmedTrafficData ? formatMs(summary.dependency_p95_ms) : "—"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">App n</dt>
              <dd className="font-mono font-medium text-slate-800">
                {hasConfirmedTrafficData ? `n=${summary.app_latency_n}` : "—"}
              </dd>
            </div>
            <div className="col-span-2 flex justify-between">
              <dt className="text-slate-500">Dep obs / errors</dt>
              <dd className="font-mono font-medium text-slate-800">
                {hasConfirmedTrafficData
                  ? `n=${summary.dependency_latency_n} / ${summary.dependency_errors} err`
                  : "—"}
              </dd>
            </div>
          </dl>
        </div>

        {/* Card 5: Incident Queue & Analyst Source */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Incident History
            </span>
            <ShieldAlert className="h-3.5 w-3.5 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-semibold tabular-nums text-slate-900">
              {isLiveApi ? (incidentTotals?.total_incidents ?? "—") : anomalyCount}
            </span>
            <span className="text-xs text-slate-500">
              {isLiveApi ? "retained incidents" : "incidents"}
            </span>
          </div>
          <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-slate-100 pt-2 text-[11px]">
            <div className="flex justify-between">
              <dt className="text-slate-500">Rows shown</dt>
              <dd className="font-mono font-medium text-slate-800">{evaluations.length}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">{isLiveApi ? "Bedrock calls today (UTC)" : "Bedrock calls"}</dt>
              <dd className="font-mono font-medium text-emerald-700" title={isLiveApi ? incidentTotals?.bedrock_date_utc : undefined}>
                {isLiveApi ? (incidentTotals?.bedrock_calls_today ?? "—") : loadedModelCalls}
              </dd>
            </div>
            <div className="col-span-2 flex items-center justify-between">
              <dt className="flex items-center gap-1 text-slate-500">
                <Cpu className="h-3 w-3" /> Rules (shown)
              </dt>
              <dd className="font-mono font-medium text-amber-700">{rulesCount}</dd>
            </div>
            <div className="col-span-2 flex justify-between">
              <dt className="text-slate-500">Active/gated (shown)</dt>
              <dd className="font-mono font-medium text-slate-800">{attentionCount}</dd>
            </div>
          </dl>
        </div>

        {/* Card 6: Source Coverage & Join Quality */}
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Source Coverage
            </span>
            {coverage?.app?.truncated || coverage?.waf?.truncated ? (
              <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
            ) : freshness.status === "fresh" ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
            ) : (
              <Info className="h-3.5 w-3.5 text-amber-600" />
            )}
          </div>
          <div className="mt-2 text-xs font-medium text-slate-800">
            {summary
              ? `${formatUtcTime(summary.window_start).slice(11, 19)}–${formatUtcTime(summary.window_end).slice(11, 20)}`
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
              <dt className="text-slate-500">Unjoined WAF Allows</dt>
              <dd className="font-mono font-medium text-slate-800">
                {coverage?.waf_unjoined_allows ?? "—"}
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Missing Req ID / Late</dt>
              <dd className="font-mono font-medium text-slate-800">
                {coverage
                  ? `${coverage.app_missing_request_id ?? 0}/${coverage.waf_missing_request_id ?? 0} · ${
                      coverage.late_events_possible ? "late?" : "ok"
                    }`
                  : "—"}
              </dd>
            </div>
          </dl>
        </div>
      </div>
    </section>
  );
};
