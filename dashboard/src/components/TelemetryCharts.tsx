import React, { useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { BarChart3, GitCompareArrows, Shield } from "lucide-react";
import type {
  DataProvenance,
  IncidentRecord,
  TelemetryCapture,
} from "../types/frostwatch";
import {
  formatMs,
  formatNumber,
  formatPercent,
  formatUtcMinute,
  formatUtcTime,
  labelIncidentType,
} from "../utils/formatters";

interface TelemetryChartsProps {
  telemetry: TelemetryCapture | null;
  selectedIncident: IncidentRecord | null;
  selectedScenario?: string;
  provenance: DataProvenance;
}

export const TelemetryCharts: React.FC<TelemetryChartsProps> = ({
  telemetry,
  selectedIncident,
  selectedScenario,
  provenance,
}) => {
  const [chartView, setChartView] = useState<"window" | "incident">("window");
  const activeView =
    chartView === "incident" && !selectedIncident && telemetry
      ? "window"
      : chartView === "window" && !telemetry && selectedIncident
        ? "incident"
        : chartView;

  const minuteSeries = useMemo(() => {
    const minutes = [...(telemetry?.minutes ?? [])].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    const points = minutes.flatMap((m, index) => {
      const point = {
        minute: formatUtcMinute(m.start),
        app_requests: m.app_requests,
        waf_allowed: m.waf_allowed,
        waf_terminated: typeof m.waf_blocked === "number" ? m.waf_blocked : m.waf_terminated,
        app_p95_ms: m.app_p95_ms,
        dependency_p95_ms: m.dependency_p95_ms,
        app_4xx: m.app_4xx,
        app_5xx: m.app_5xx,
        login_failures: m.login_failures,
        cart_added: m.cart_added,
        checkout_completed: m.checkout_completed,
      };
      const precedingEnd = index > 0 ? Date.parse(minutes[index - 1].end) : NaN;
      return Date.parse(m.start) > precedingEnd
        ? [{ minute: formatUtcMinute(minutes[index - 1].end) }, point]
        : [point];
    });
    const previousEnd = minutes.length ? Date.parse(minutes[minutes.length - 1].end) : -Infinity;
    const preview = (telemetry?.live_preview?.minutes ?? []).filter((m) => Date.parse(m.start) >= previousEnd);
    if (preview.length && minutes.length && Date.parse(preview[0].start) > previousEnd) {
      points.push({ minute: formatUtcMinute(minutes[minutes.length - 1].end) });
    }
    return [...points, ...preview.map((m) => ({
      minute: `${formatUtcMinute(m.start)}*`, app_requests: m.app_requests,
      waf_allowed: m.waf_allowed, waf_terminated: m.waf_blocked ?? m.waf_terminated,
      app_p95_ms: m.app_p95_ms, dependency_p95_ms: m.dependency_p95_ms,
      app_4xx: m.app_4xx, app_5xx: m.app_5xx, login_failures: m.login_failures,
      cart_added: m.cart_added, checkout_completed: m.checkout_completed,
    }))];
  }, [telemetry?.minutes, telemetry?.live_preview]);

  const routeTotals = useMemo(() => {
    const endpointRows = telemetry?.summary?.endpoint_breakdown;
    if (Array.isArray(endpointRows) && endpointRows.length > 0) {
      return endpointRows.map((row) => ({
        key: `${row.method}:${row.path_pattern}`,
        route: `${row.method} ${row.path_pattern} (${row.route_group})`,
        waf_requests: row.waf_requests,
        waf_allowed: row.waf_allowed,
        waf_blocked: row.waf_blocked,
        app_requests: row.app_requests,
        app_success: row.app_success,
        errors: row.app_4xx + row.app_5xx,
        max_app_p95_ms: row.app_p95_ms,
        max_dep_p95_ms: null as number | null,
        conversions: null as number | null,
      }));
    }

    const agg: Record<
      string,
      {
        key: string;
        route: string;
        app_requests: number;
        waf_requests: number;
        waf_allowed: number;
        waf_blocked: number;
        app_success: number;
        max_app_p95_ms: number | null;
        max_dep_p95_ms: number | null;
        errors: number;
        conversions: number;
      }
    > = {};
    for (const m of telemetry?.minutes ?? []) {
      for (const [route, stats] of Object.entries(m.routes ?? {})) {
        const cur = agg[route] ?? {
          key: route,
          route,
          app_requests: 0,
          waf_requests: 0,
          waf_allowed: 0,
          waf_blocked: 0,
          app_success: 0,
          max_app_p95_ms: null,
          max_dep_p95_ms: null,
          errors: 0,
          conversions: 0,
        };
        cur.app_requests += stats.app_requests;
        cur.waf_requests += stats.waf_requests;
        cur.waf_allowed += stats.waf_allowed;
        cur.waf_blocked +=
          typeof stats.waf_blocked === "number" ? stats.waf_blocked : stats.waf_terminated;
        cur.app_success +=
          typeof stats.app_success === "number"
            ? stats.app_success
            : Math.max(0, stats.app_requests - stats.app_4xx - stats.app_5xx);
        cur.errors += stats.app_4xx + stats.app_5xx;
        cur.conversions += stats.cart_added + stats.checkout_completed;
        if (stats.app_p95_ms !== null) {
          cur.max_app_p95_ms =
            cur.max_app_p95_ms === null ? stats.app_p95_ms : Math.max(cur.max_app_p95_ms, stats.app_p95_ms);
        }
        if (stats.dependency_p95_ms !== null) {
          cur.max_dep_p95_ms =
            cur.max_dep_p95_ms === null
              ? stats.dependency_p95_ms
              : Math.max(cur.max_dep_p95_ms, stats.dependency_p95_ms);
        }
        agg[route] = cur;
      }
    }
    return Object.values(agg).sort((a, b) => b.waf_requests - a.waf_requests);
  }, [telemetry?.minutes, telemetry?.summary?.endpoint_breakdown]);

  const incidentBlockChart = useMemo(
    () =>
      (selectedIncident?.evidence ?? []).map((b) => ({
        block: b.id,
        current_reqs: b.metrics.current.requests,
        baseline_reqs: b.metrics.baseline.requests ?? 0,
        current_p95_ms: b.metrics.current.app_p95_ms ?? 0,
        baseline_p95_ms: b.metrics.baseline.app_p95_ms ?? 0,
        current_dep_ms: b.metrics.current.dependency_p95_ms ?? 0,
        current_login_fail_pct:
          b.metrics.current.login_failure_rate !== null
            ? Number((b.metrics.current.login_failure_rate * 100).toFixed(1))
            : 0,
        current_5xx_pct:
          b.metrics.current.error_5xx_rate !== null
            ? Number((b.metrics.current.error_5xx_rate * 100).toFixed(1))
            : 0,
      })),
    [selectedIncident?.evidence]
  );

  const isLiveApi = provenance === "live_api";
  const animateCharts = !isLiveApi;
  const wafRules = telemetry?.summary?.waf_rules ?? null;
  const hasEndpointBreakdown = Boolean(telemetry?.summary?.endpoint_breakdown?.length);

  return (
    <section
      aria-label="Telemetry metrics and charts"
      className="rounded-lg border border-slate-200 bg-white shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-slate-600" />
          <h2 className="text-sm font-semibold text-slate-900">
            Telemetry Time-Series &amp; Route Signals
          </h2>
          <span
            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
              activeView === "window" && !isLiveApi
                ? "bg-teal-50 text-teal-800"
                : activeView === "incident"
                  ? "bg-amber-50 text-amber-800"
                  : "bg-emerald-50 text-emerald-800"
            }`}
          >
            {activeView === "window"
              ? isLiveApi
                ? "LIVE API SERIES"
                : "CAPTURED AWS TELEMETRY"
              : `INCIDENT EVIDENCE (${selectedScenario ? selectedScenario.toUpperCase() : "SELECTED"})`}
          </span>
        </div>

        <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-xs">
          <button
            type="button"
            disabled={!telemetry}
            onClick={() => setChartView("window")}
            className={`rounded px-3 py-1 font-medium transition-colors disabled:opacity-40 ${
              activeView === "window"
                ? "bg-white text-slate-900 shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Telemetry Window ({telemetry?.minutes.length ?? 0}m)
          </button>
          <button
            type="button"
            disabled={!selectedIncident}
            onClick={() => setChartView("incident")}
            className={`inline-flex items-center gap-1.5 rounded px-3 py-1 font-medium transition-colors disabled:opacity-40 ${
              activeView === "incident"
                ? "bg-white text-slate-900 shadow-sm"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <GitCompareArrows className="h-3.5 w-3.5" />
            Incident Baseline vs Current
          </button>
        </div>
      </div>

      {activeView === "window" && telemetry ? (
        <div className="space-y-4 p-4">
          {isLiveApi && (
            <p className="text-[11px] text-slate-500">
              {minuteSeries.length ? "Settled minutes plus provisional observations marked * · counts can increase as logs arrive." : "Awaiting settled historical aggregates. Current observations appear in the overview."}
            </p>
          )}
          {/* Separated WAF Edge vs Application Time-Series Charts */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Chart 1: WAF Edge Traffic (Strictly Edge) */}
            <div className="rounded-md border border-teal-200/80 bg-teal-50/20 p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="rounded border border-teal-200 bg-teal-50 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-teal-800">
                    WAF EDGE
                  </span>
                  <h3 className="text-xs font-semibold text-slate-800">
                    Allowed vs Blocked Requests
                  </h3>
                </div>
                <span className="font-mono text-[10px] text-slate-500">req / min</span>
              </div>
              <div className="h-48 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={minuteSeries} margin={{ top: 6, right: 8, left: -18, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="minute" tick={{ fontSize: 10, fill: "#64748B" }} />
                    <YAxis tick={{ fontSize: 10, fill: "#64748B" }} allowDecimals={false} />
                    <Tooltip
                      contentStyle={{
                        fontSize: "11px",
                        borderRadius: "6px",
                        borderColor: "#CBD5E1",
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: "11px" }} />
                    <Area
                      type="monotone"
                      dataKey="waf_allowed"
                      name="WAF Allowed"
                      stroke="#0F766E"
                      fill="#CCFBF1"
                      strokeWidth={2}
                      dot={{ r: 2 }}
                      connectNulls={false}
                      isAnimationActive={animateCharts}
                    />
                    <Area
                      type="monotone"
                      dataKey="waf_terminated"
                      name="WAF Blocked / Terminated"
                      stroke="#B91C1C"
                      fill="#FEE2E2"
                      strokeWidth={2}
                      dot={{ r: 2 }}
                      connectNulls={false}
                      isAnimationActive={animateCharts}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Chart 2: Application Requests (Strictly Application) */}
            <div className="rounded-md border border-slate-200 bg-slate-50/40 p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-slate-700">
                    APP
                  </span>
                  <h3 className="text-xs font-semibold text-slate-800">
                    Application Requests
                  </h3>
                </div>
                <span className="font-mono text-[10px] text-slate-500">req / min</span>
              </div>
              <div className="h-48 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={minuteSeries} margin={{ top: 6, right: 8, left: -18, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="minute" tick={{ fontSize: 10, fill: "#64748B" }} />
                    <YAxis tick={{ fontSize: 10, fill: "#64748B" }} allowDecimals={false} />
                    <Tooltip
                      contentStyle={{
                        fontSize: "11px",
                        borderRadius: "6px",
                        borderColor: "#CBD5E1",
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: "11px" }} />
                    <Area
                      type="monotone"
                      dataKey="app_requests"
                      name="App Requests"
                      stroke="#1E293B"
                      fill="#E2E8F0"
                      strokeWidth={2}
                      dot={{ r: 2 }}
                      connectNulls={false}
                      isAnimationActive={animateCharts}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Chart 3: Application & Dependency p95 Latency */}
            <div className="rounded-md border border-slate-200 bg-slate-50/40 p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-slate-700">
                    APP
                  </span>
                  <h3 className="text-xs font-semibold text-slate-800">
                    Application &amp; Dependency Latency (p95)
                  </h3>
                </div>
                <span className="font-mono text-[10px] text-slate-500">ms (null = no obs)</span>
              </div>
              <div className="h-48 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={minuteSeries} margin={{ top: 6, right: 8, left: -10, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="minute" tick={{ fontSize: 10, fill: "#64748B" }} />
                    <YAxis tick={{ fontSize: 10, fill: "#64748B" }} />
                    <Tooltip
                      formatter={(value) =>
                        typeof value === "number" ? `${value.toFixed(1)} ms` : "—"
                      }
                      contentStyle={{
                        fontSize: "11px",
                        borderRadius: "6px",
                        borderColor: "#CBD5E1",
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: "11px" }} />
                    <Line
                      type="monotone"
                      dataKey="app_p95_ms"
                      name="App p95 (ms)"
                      stroke="#0F172A"
                      strokeWidth={2}
                      dot={{ r: 3 }}
                      connectNulls={false}
                      isAnimationActive={animateCharts}
                    />
                    <Line
                      type="monotone"
                      dataKey="dependency_p95_ms"
                      name="Dependency p95 (ms)"
                      stroke="#B45309"
                      strokeWidth={2}
                      dot={{ r: 3 }}
                      connectNulls={false}
                      isAnimationActive={animateCharts}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Chart 4: Errors, Auth Failures & Business Funnel */}
            <div className="rounded-md border border-slate-200 bg-slate-50/40 p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-slate-700">
                    APP
                  </span>
                  <h3 className="text-xs font-semibold text-slate-800">
                    Errors, Auth Failures &amp; Funnel Activity
                  </h3>
                </div>
                <span className="font-mono text-[10px] text-slate-500">count</span>
              </div>
              <div className="h-48 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={minuteSeries} margin={{ top: 6, right: 8, left: -18, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="minute" tick={{ fontSize: 10, fill: "#64748B" }} />
                    <YAxis tick={{ fontSize: 10, fill: "#64748B" }} allowDecimals={false} />
                    <Tooltip
                      contentStyle={{
                        fontSize: "11px",
                        borderRadius: "6px",
                        borderColor: "#CBD5E1",
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: "11px" }} />
                    <Bar dataKey="app_5xx" name="App 5xx" fill="#DC2626" radius={[2, 2, 0, 0]} isAnimationActive={animateCharts} />
                    <Bar dataKey="app_4xx" name="App 4xx" fill="#F59E0B" radius={[2, 2, 0, 0]} isAnimationActive={animateCharts} />
                    <Bar dataKey="login_failures" name="Login Fails" fill="#7C3AED" radius={[2, 2, 0, 0]} isAnimationActive={animateCharts} />
                    <Bar dataKey="cart_added" name="Cart Adds" fill="#0F766E" radius={[2, 2, 0, 0]} isAnimationActive={animateCharts} />
                    <Bar dataKey="checkout_completed" name="Checkouts" fill="#0284C7" radius={[2, 2, 0, 0]} isAnimationActive={animateCharts} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Permanent vs Dynamic WAF Rule Activity */}
          <div className="rounded-md border border-teal-200/80 bg-teal-50/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Shield className="h-3.5 w-3.5 text-teal-800" />
                <h3 className="text-xs font-semibold text-slate-800">
                  WAF Rule Ownership Breakdown (Permanent Admin vs Dynamic Frostwatch)
                </h3>
              </div>
              <span className="font-mono text-[10px] text-slate-500">
                source={wafRules?.source ?? "unavailable on current backend"}
              </span>
            </div>

            {wafRules && (wafRules.permanent_rules || wafRules.dynamic_rules) ? (
              <div className="mt-2.5 grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded border border-slate-200 bg-white p-2.5 text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-800">Permanent Admin Rules</span>
                    <span className="font-mono text-[10px] text-slate-600">
                      count={formatNumber(wafRules.permanent_rules?.rule_count)} · matched=
                      {formatNumber(wafRules.permanent_rules?.matched_requests)} · blocked=
                      {formatNumber(wafRules.permanent_rules?.blocked_requests)}
                    </span>
                  </div>
                  {wafRules.permanent_rules?.rules?.length ? (
                    <ul className="mt-1.5 space-y-1 font-mono text-[10px] text-slate-700">
                      {wafRules.permanent_rules.rules.map((r) => (
                        <li key={r.rule_id} className="flex justify-between gap-2">
                          <span className="truncate">{r.rule_id}</span>
                          <span>
                            {r.action} ({r.matched_requests})
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-[10px] text-slate-500">
                      No permanent rule matches reported in this window.
                    </p>
                  )}
                </div>

                <div className="rounded border border-teal-200 bg-white p-2.5 text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-teal-900">
                      Temporary Frostwatch Rules
                    </span>
                    <span className="font-mono text-[10px] text-teal-800">
                      count={formatNumber(wafRules.dynamic_rules?.rule_count)} · matched=
                      {formatNumber(wafRules.dynamic_rules?.matched_requests)} · blocked=
                      {formatNumber(wafRules.dynamic_rules?.blocked_requests)}
                    </span>
                  </div>
                  {wafRules.dynamic_rules?.rules?.length ? (
                    <ul className="mt-1.5 space-y-1 font-mono text-[10px] text-slate-700">
                      {wafRules.dynamic_rules.rules.map((r) => (
                        <li key={r.rule_id} className="flex flex-wrap justify-between gap-2">
                          <span className="truncate">
                            {r.rule_id}
                            {r.scope ? ` (${r.scope})` : ""}
                          </span>
                          <span>
                            {r.action} ({r.matched_requests})
                            {r.limit_per_minute ? ` · ${r.limit_per_minute}/m` : ""}
                            {r.expires_at ? ` · exp ${formatUtcTime(r.expires_at).slice(11, 19)}Z` : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-[10px] text-slate-500">
                      No temporary Frostwatch mitigation rules active in this window.
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <p className="mt-1.5 text-[11px] text-slate-600">
                Per-rule activity (<span className="font-mono">waf_rules</span>) is not yet
                reported by this backend. Permanent admin-managed rules are never altered by
                Frostwatch mitigation or rollback.
              </p>
            )}
          </div>

          {/* Endpoint-wise Traffic Breakdown Table (WAF and App Columns Clearly Separated) */}
          {routeTotals.length > 0 && (
            <div className="overflow-x-auto rounded-md border border-slate-200">
              <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-[10px] text-slate-500">
                <span className="font-semibold uppercase tracking-wider text-slate-600">
                  {hasEndpointBreakdown
                    ? "Endpoint-wise Traffic (Current Observation Window)"
                    : "Endpoint Group Traffic (Aggregated Across Displayed Minutes)"}
                </span>
                <span className="font-mono">WAF edge &amp; App columns are independent</span>
              </div>
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Endpoint / Group</th>
                    <th className="border-l border-teal-100 bg-teal-50/40 px-3 py-2 text-right text-teal-800">
                      WAF Reqs
                    </th>
                    <th className="bg-teal-50/40 px-3 py-2 text-right text-teal-800">
                      WAF Allow
                    </th>
                    <th className="bg-teal-50/40 px-3 py-2 text-right text-teal-800">
                      WAF Block
                    </th>
                    <th className="border-l border-slate-200 px-3 py-2 text-right">App Reqs</th>
                    <th className="px-3 py-2 text-right">
                      {hasEndpointBreakdown ? "2xx" : "Non-4xx/5xx"}
                    </th>
                    <th className="px-3 py-2 text-right">4xx + 5xx</th>
                    <th className="px-3 py-2 text-right">App p95</th>
                    <th className="px-3 py-2 text-right">Dep p95</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white font-mono text-[11px]">
                  {routeTotals.map((row) => (
                    <tr key={row.key} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-semibold text-slate-800">{row.route}</td>
                      <td className="border-l border-teal-100 bg-teal-50/15 px-3 py-2 text-right text-slate-700">
                        {formatNumber(row.waf_requests)}
                      </td>
                      <td className="bg-teal-50/15 px-3 py-2 text-right text-emerald-700">
                        {formatNumber(row.waf_allowed)}
                      </td>
                      <td className="bg-teal-50/15 px-3 py-2 text-right text-red-700">
                        {row.waf_blocked !== null ? formatNumber(row.waf_blocked) : "—"}
                      </td>
                      <td className="border-l border-slate-200 px-3 py-2 text-right text-slate-800">
                        {formatNumber(row.app_requests)}
                      </td>
                      <td className="px-3 py-2 text-right text-emerald-700">
                        {row.app_success !== null ? formatNumber(row.app_success) : "—"}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-700">{formatNumber(row.errors)}</td>
                      <td className="px-3 py-2 text-right text-slate-700">
                        {formatMs(row.max_app_p95_ms)}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-700">
                        {formatMs(row.max_dep_p95_ms)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : selectedIncident ? (
        <div className="space-y-3 p-4">
          <p className="text-xs text-slate-600">
            Comparing observation minute (<span className="font-mono">{formatUtcMinute(selectedIncident.observation_window.start)}–{formatUtcMinute(selectedIncident.observation_window.end)}</span>)
            against 5-minute median baseline for <strong className="text-slate-900">{labelIncidentType(selectedIncident.primary_type)}</strong>.
          </p>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="rounded-md border border-slate-200 bg-slate-50/40 p-3">
              <h3 className="mb-2 text-xs font-semibold text-slate-800">
                Route Volume: Baseline vs Current
              </h3>
              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={incidentBlockChart} margin={{ top: 6, right: 8, left: -18, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="block" tick={{ fontSize: 11, fill: "#475569" }} />
                    <YAxis tick={{ fontSize: 10, fill: "#64748B" }} allowDecimals={false} />
                    <Tooltip contentStyle={{ fontSize: "11px", borderRadius: "6px" }} />
                    <Legend wrapperStyle={{ fontSize: "11px" }} />
                    <Bar dataKey="baseline_reqs" name="Baseline Reqs" fill="#94A3B8" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="current_reqs" name="Current Reqs" fill="#0F172A" radius={[2, 2, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="rounded-md border border-slate-200 bg-slate-50/40 p-3">
              <h3 className="mb-2 text-xs font-semibold text-slate-800">
                Route Latency p95 (ms)
              </h3>
              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={incidentBlockChart} margin={{ top: 6, right: 8, left: -10, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="block" tick={{ fontSize: 11, fill: "#475569" }} />
                    <YAxis tick={{ fontSize: 10, fill: "#64748B" }} />
                    <Tooltip contentStyle={{ fontSize: "11px", borderRadius: "6px" }} />
                    <Legend wrapperStyle={{ fontSize: "11px" }} />
                    <Bar dataKey="baseline_p95_ms" name="Baseline App p95" fill="#CBD5E1" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="current_p95_ms" name="Current App p95" fill="#0F766E" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="current_dep_ms" name="Current Dep p95" fill="#B45309" radius={[2, 2, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="rounded-md border border-slate-200 bg-slate-50/40 p-3">
              <h3 className="mb-2 text-xs font-semibold text-slate-800">
                Login Failure Rate &amp; 5xx Error Rate (%)
              </h3>
              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={incidentBlockChart} margin={{ top: 6, right: 8, left: -10, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                    <XAxis dataKey="block" tick={{ fontSize: 11, fill: "#475569" }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 10, fill: "#64748B" }} />
                    <Tooltip
                      formatter={(val) =>
                        typeof val === "number" ? formatPercent(val / 100) : "—"
                      }
                      contentStyle={{ fontSize: "11px", borderRadius: "6px" }}
                    />
                    <Legend wrapperStyle={{ fontSize: "11px" }} />
                    <Bar dataKey="current_login_fail_pct" name="Login Fail %" fill="#B91C1C" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="current_5xx_pct" name="App 5xx %" fill="#EA580C" radius={[2, 2, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="p-6 text-center text-xs text-slate-500">
          No telemetry window or incident evidence loaded.
        </div>
      )}
    </section>
  );
};
