import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  FlaskConical,
  Search,
  Sparkles,
} from "lucide-react";
import type { DataProvenance, WatcherEvaluationEntry } from "../types/frostwatch";
import {
  formatPercent,
  formatUtcMinute,
  labelIncidentType,
  severityClasses,
  stateClasses,
} from "../utils/formatters";

interface IncidentListProps {
  entries: WatcherEvaluationEntry[];
  selectedKey: string;
  provenance?: DataProvenance;
  onSelect: (key: string) => void;
}

type QueueFilter = "all" | "attention" | "planned" | "closed" | "normal";

const ATTENTION_STATES = new Set([
  "PENDING_APPROVAL",
  "VALIDATING",
  "APPLYING",
  "VERIFYING",
  "ROLLING_BACK",
  "NEEDS_REVIEW",
]);

const CLOSED_STATES = new Set([
  "OBSERVED",
  "RESOLVED",
  "ROLLED_BACK",
  "REJECTED",
  "EXPIRED",
  "FAILED",
]);

export const IncidentList: React.FC<IncidentListProps> = ({
  entries,
  selectedKey,
  provenance,
  onSelect,
}) => {
  const [filter, setFilter] = useState<QueueFilter>("all");
  const [search, setSearch] = useState("");

  const counts = useMemo(() => {
    let attention = 0;
    let planned = 0;
    let closed = 0;
    let normal = 0;
    for (const item of entries) {
      if (!item.incident) {
        normal += 1;
      } else if (ATTENTION_STATES.has(item.incident.state)) {
        attention += 1;
      } else if (item.incident.state === "PLANNED") {
        planned += 1;
      } else {
        closed += 1;
      }
    }
    return { all: entries.length, attention, planned, closed, normal };
  }, [entries]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (filter === "attention") {
        if (!entry.incident || !ATTENTION_STATES.has(entry.incident.state)) return false;
      } else if (filter === "planned") {
        if (!entry.incident || entry.incident.state !== "PLANNED") return false;
      } else if (filter === "closed") {
        if (!entry.incident || !CLOSED_STATES.has(entry.incident.state)) return false;
      } else if (filter === "normal") {
        if (entry.incident !== null) return false;
      }

      if (!q) return true;
      const inc = entry.incident;
      return (
        (entry.suite || "").toLowerCase().includes(q) ||
        (entry.scenario || "").toLowerCase().includes(q) ||
        entry.decision.toLowerCase().includes(q) ||
        (inc?.incident_id || "").toLowerCase().includes(q) ||
        (inc?.state || "").toLowerCase().includes(q) ||
        (inc?.primary_type || "").toLowerCase().includes(q) ||
        (inc?.summary || "").toLowerCase().includes(q) ||
        (inc?.watcher_signals || []).some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [entries, filter, search]);

  return (
    <aside
      aria-label="Incidents and Watcher queue"
      className="flex flex-col rounded-lg border border-slate-200 bg-white shadow-sm"
    >
      <div className="border-b border-slate-200 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              Incidents &amp; Lifecycle Queue
            </h2>
            {provenance && (
              <span
                className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase ${
                  provenance === "live_api"
                    ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                    : provenance === "mock_lifecycle_replay"
                      ? "border-fuchsia-200 bg-fuchsia-50 text-fuchsia-800"
                      : provenance === "imported_file"
                        ? "border-indigo-200 bg-indigo-50 text-indigo-800"
                        : "border-amber-200 bg-amber-50 text-amber-900"
                }`}
              >
                {provenance === "live_api"
                  ? "LIVE"
                  : provenance === "mock_lifecycle_replay"
                    ? "MOCK REPLAY"
                    : provenance === "imported_file"
                      ? "IMPORTED"
                      : "SAVED / OFFLINE"}
              </span>
            )}
          </div>
          <span className="font-mono text-[11px] text-slate-500">
            {provenance === "live_api" ? "auto-refresh · " : ""}
            {filtered.length}/{entries.length}
          </span>
        </div>

        <div className="relative mt-2.5">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by ID, state, suite, scenario..."
            className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-500 focus:bg-white focus:outline-none"
          />
        </div>

        <div className="mt-2.5 flex flex-wrap gap-1 text-[11px]">
          {(
            [
              ["all", `All (${counts.all})`],
              ...(counts.attention > 0 ? [["attention", `Action / Review (${counts.attention})`] as const] : []),
              ...(counts.planned > 0 ? [["planned", `Planned (${counts.planned})`] as const] : []),
              ["closed", `Observed / Closed (${counts.closed})`],
              ...(counts.normal > 0 ? [["normal", `Normal (${counts.normal})`] as const] : []),
            ] as Array<[QueueFilter, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`rounded px-2 py-1 font-medium transition-colors ${
                filter === key
                  ? "bg-slate-900 text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="divide-y divide-slate-100 overflow-y-auto lg:max-h-[1150px]">
        {filtered.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            {provenance === "live_api" && entries.length === 0
              ? "No live incidents returned by GET /incidents yet. Recent Watcher checks may be normal, awaiting sufficient evidence, or awaiting investigation."
              : "No matching incidents or Watcher evaluations."}
          </div>
        ) : (
          filtered.map((entry) => {
            const selected = entry.record_key === selectedKey;
            const inc = entry.incident;

            if (!inc) {
              return (
                <button
                  key={entry.record_key}
                  type="button"
                  onClick={() => onSelect(entry.record_key)}
                  className={`block w-full p-3.5 text-left transition-colors ${
                    selected
                      ? "border-l-2 border-l-slate-900 bg-slate-50"
                      : "hover:bg-slate-50/70"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                      {entry.scenario ? `Scenario: ${entry.scenario}` : "Watcher Check"}
                    </span>
                    <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-emerald-800">
                      {entry.decision}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {entry.requests ? `${entry.requests} requests evaluated · ` : ""}
                    No anomaly signals triggered; Bedrock skipped.
                  </p>
                </button>
              );
            }

            const changeActions = inc.proposed_actions.filter((a) => a.type !== "observe");
            const sandboxNonObserve = (inc.sandbox_results ?? []).filter(
              (s) => s.status !== "observe"
            );
            const needsReview = inc.state === "NEEDS_REVIEW";

            return (
              <button
                key={entry.record_key}
                type="button"
                onClick={() => onSelect(entry.record_key)}
                className={`block w-full p-3.5 text-left transition-colors ${
                  selected
                    ? "border-l-2 border-l-slate-900 bg-slate-100/80"
                    : needsReview
                      ? "bg-red-50/50 hover:bg-red-50"
                      : "hover:bg-slate-50"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {entry.suite && (
                        <span className="rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                          {entry.suite}
                        </span>
                      )}
                      {entry.scenario && (
                        <span className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-slate-800">
                          {entry.scenario}
                        </span>
                      )}
                      <span className="text-xs font-semibold text-slate-900">
                        {labelIncidentType(inc.primary_type)}
                      </span>
                    </div>
                    <p className="mt-0.5 font-mono text-[10px] text-slate-500">
                      {inc.incident_id.slice(0, 16)}… ·{" "}
                      {formatUtcMinute(inc.observation_window.start)}–
                      {formatUtcMinute(inc.observation_window.end)}
                    </p>
                  </div>

                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${stateClasses(
                      inc.state
                    )}`}
                  >
                    {inc.state}
                  </span>
                </div>

                {needsReview && (
                  <div className="mt-1.5 flex items-center gap-1.5 rounded bg-red-100 px-2 py-1 text-[10px] font-semibold text-red-900">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    Manual review required — rollback could not confirm restore
                  </div>
                )}

                <p className="mt-2 line-clamp-2 text-[11px] leading-relaxed text-slate-600">
                  {inc.summary}
                </p>

                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${severityClasses(
                        inc.severity
                      )}`}
                    >
                      {inc.severity}
                    </span>

                    <span className="font-mono text-[10px] text-slate-600">
                      conf {formatPercent(inc.confidence, 0)}
                    </span>

                    {inc.analysis_source === "bedrock" ? (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800">
                        <Sparkles className="h-2.5 w-2.5" />
                        Bedrock
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                        <Cpu className="h-2.5 w-2.5" />
                        Rules
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 font-mono text-[10px]">
                    {inc.approval && (
                      <span
                        className={`rounded px-1.5 py-0.5 ${
                          inc.approval.status === "pending"
                            ? "bg-amber-100 text-amber-900"
                            : inc.approval.status === "expired"
                              ? "bg-stone-200 text-stone-700"
                              : inc.approval.status === "approved"
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-red-100 text-red-800"
                        }`}
                      >
                        appr:{inc.approval.status}
                      </span>
                    )}
                    {sandboxNonObserve.length > 0 ? (
                      <span className="inline-flex items-center gap-1 text-slate-600">
                        <FlaskConical className="h-3 w-3" />
                        {sandboxNonObserve[0].status}
                      </span>
                    ) : changeActions.length > 0 ? (
                      <span className="inline-flex items-center gap-1 font-semibold text-amber-800">
                        <AlertCircle className="h-3 w-3" />
                        {changeActions.length} draft
                      </span>
                    ) : (
                      <span className="text-slate-400">observe</span>
                    )}
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
};
