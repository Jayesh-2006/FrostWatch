import React, { useState } from "react";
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
import { BarChart3, GitCompareArrows } from "lucide-react";
import type {
  DataProvenance,
  IncidentRecord,
  TelemetryCapture,
} from "../types/frostwatch";
import {
  formatMs,
  formatPercent,
  formatUtcMinute,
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
  const [chartView, setChartView] = useState<"window" | "incident">(
    telemetry ? "window" : "incident"
  );
  const activeView =
    chartView === "incident" && !selectedIncident && telemetry
      ? "window"
      : chartView === "window" && !telemetry && selectedIncident
        ? "incident"
        : chartView;

  const minuteSeries = (telemetry?.minutes ?? []).map((m) => ({
    minute: formatUtcMinute(m.start),
    app_requests: m.app_requests,
    waf_allowed: m.waf_allowed,
    waf_terminated: m.waf_terminated,
    app_p95_ms: m.app_p95_ms,
    dependency_p95_ms: m.dependency_p95_ms,
    error_rate_pct: m.app_error_rate !== null ? Number((m.app_error_rate * 100).toFixed(2)) : 0,
    app_4xx: m.app_4xx,
    app_5xx: m.app_5xx,
    login_failures: m.login_failures,
    cart_added: m.cart_added,
    checkout_completed: m.checkout_completed,
  }));

  const routeTotals = React.useMemo(() => {
    const agg: Record<
      string,
      {
        route: string;
        app_requests: number;
        waf_requests: number;
        max_app_p95_ms: number | null;
        max_dep_p95_ms: number | null;
        errors: number;
        conversions: number;
      }
    > = {};
    for (const m of telemetry?.minutes ?? []) {
      for (const [route, stats] of Object.entries(m.routes ?? {})) {
        const cur = agg[route] ?? {
          route,
          app_requests: 0,
          waf_requests: 0,
          max_app_p95_ms: null,
          max_dep_p95_ms: null,
          errors: 0,
          conversions: 0,
        };
        cur.app_requests += stats.app_requests;
        cur.waf_requests += stats.waf_requests;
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
  }, [telemetry]);

  const incidentBlockChart = (selectedIncident?.evidence ?? []).map((b) => ({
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
  }));

  const isLiveApi = provenance === "live_api";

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
            Telemetry Window ({minuteSeries.length}m)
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
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {/* Chart 1: Traffic & WAF Edge Requests */}
            <div className="rounded-md border border-slate-200 bg-slate-50/40 p-3">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-800">
                  Request Traffic &amp; Edge Actions
                </h3>
                <span className="font-mono text-[10px] text-slate-500">req / min</span>
              </div>
              <div className="h-52 w-full">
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
                    />
                    <Area
                      type="monotone"
                      dataKey="app_requests"
                      name="App Requests"
                      stroke="#1E293B"
                      fill="#E2E8F0"
                      strokeWidth={2}
                    />
                    <Area
                      type="monotone"
                      dataKey="waf_terminated"
                      name="WAF Blocked"
                      stroke="#B91C1C"
                      fill="#FEE2E2"
                      strokeWidth={2}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Chart 2: Application & Dependency p95 Latency */}
            <div className="rounded-md border border-slate-200 bg-slate-50/40 p-3">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-800">
                  Application &amp; Dependency Latency (p95)
                </h3>
                <span className="font-mono text-[10px] text-slate-500">ms (null = no obs)</span>
              </div>
              <div className="h-52 w-full">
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
                    />
                    <Line
                      type="monotone"
                      dataKey="dependency_p95_ms"
                      name="Dependency p95 (ms)"
                      stroke="#B45309"
                      strokeWidth={2}
                      dot={{ r: 3 }}
                      connectNulls={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Chart 3: Error Rate & Auth/Business Outcomes */}
            <div className="rounded-md border border-slate-200 bg-slate-50/40 p-3">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-800">
                  Errors, Auth Failures &amp; Funnel Activity
                </h3>
                <span className="font-mono text-[10px] text-slate-500">count / %</span>
              </div>
              <div className="h-52 w-full">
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
                    <Bar dataKey="app_5xx" name="App 5xx" fill="#DC2626" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="app_4xx" name="App 4xx" fill="#F59E0B" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="login_failures" name="Login Fails" fill="#7C3AED" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="cart_added" name="Cart Adds" fill="#0F766E" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="checkout_completed" name="Checkouts" fill="#0284C7" radius={[2, 2, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Per-Route Breakdown Table */}
          {routeTotals.length > 0 && (
            <div className="overflow-x-auto rounded-md border border-slate-200">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Route Group</th>
                    <th className="px-3 py-2 text-right">App Reqs</th>
                    <th className="px-3 py-2 text-right">WAF Reqs</th>
                    <th className="px-3 py-2 text-right">Peak App p95</th>
                    <th className="px-3 py-2 text-right">Peak Dep p95</th>
                    <th className="px-3 py-2 text-right">4xx + 5xx</th>
                    <th className="px-3 py-2 text-right">Cart / Checkout</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white font-mono text-[11px]">
                  {routeTotals.map((row) => (
                    <tr key={row.route} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-semibold text-slate-800">{row.route}</td>
                      <td className="px-3 py-2 text-right text-slate-700">{row.app_requests}</td>
                      <td className="px-3 py-2 text-right text-slate-700">{row.waf_requests}</td>
                      <td className="px-3 py-2 text-right text-slate-700">
                        {formatMs(row.max_app_p95_ms)}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-700">
                        {formatMs(row.max_dep_p95_ms)}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-700">{row.errors}</td>
                      <td className="px-3 py-2 text-right text-slate-700">{row.conversions}</td>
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
          {isLiveApi && !telemetry
            ? "Connected to Live Operator API — no completed telemetry window persisted yet."
            : "No telemetry window or incident evidence loaded."}
        </div>
      )}
    </section>
  );
};
