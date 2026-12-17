import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Search,
  Sparkles,
} from "lucide-react";
import type { WatcherEvaluationEntry } from "../types/frostwatch";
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
  onSelect: (key: string) => void;
}

type QueueFilter = "all" | "planned" | "observed" | "normal";

export const IncidentList: React.FC<IncidentListProps> = ({
  entries,
  selectedKey,
  onSelect,
}) => {
  const [filter, setFilter] = useState<QueueFilter>("all");
  const [search, setSearch] = useState("");

  const counts = useMemo(() => {
    let planned = 0;
    let observed = 0;
    let normal = 0;
    for (const item of entries) {
      if (!item.incident) {
        normal += 1;
      } else if (
        item.incident.state === "PLANNED" ||
        item.incident.state === "PENDING_APPROVAL"
      ) {
        planned += 1;
      } else {
        observed += 1;
      }
    }
    return { all: entries.length, planned, observed, normal };
  }, [entries]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (filter === "planned") {
        if (
          !entry.incident ||
          !["PLANNED", "PENDING_APPROVAL", "VALIDATING", "APPLYING", "VERIFYING"].includes(
            entry.incident.state
          )
        ) {
          return false;
        }
      } else if (filter === "observed") {
        if (
          !entry.incident ||
          ["PLANNED", "PENDING_APPROVAL", "VALIDATING", "APPLYING", "VERIFYING"].includes(
            entry.incident.state
          )
        ) {
          return false;
        }
      } else if (filter === "normal") {
        if (entry.incident !== null) return false;
      }

      if (!q) return true;
      const inc = entry.incident;
      return (
        (entry.scenario || "").toLowerCase().includes(q) ||
        entry.decision.toLowerCase().includes(q) ||
        (inc?.incident_id || "").toLowerCase().includes(q) ||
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
          <h2 className="text-sm font-semibold text-slate-900">
            Incidents &amp; Watcher Evaluations
          </h2>
          <span className="font-mono text-[11px] text-slate-500">
            {filtered.length}/{entries.length}
          </span>
        </div>

        <div className="relative mt-2.5">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by ID, scenario, type, signal..."
            className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-500 focus:bg-white focus:outline-none"
          />
        </div>

        <div className="mt-2.5 flex flex-wrap gap-1.5 text-[11px]">
          {(
            [
              ["all", `All (${counts.all})`],
              ["planned", `Planned (${counts.planned})`],
              ["observed", `Observed (${counts.observed})`],
              ["normal", `Normal (${counts.normal})`],
            ] as const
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

      <div className="divide-y divide-slate-100 overflow-y-auto lg:max-h-[960px]">
        {filtered.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No matching incidents or Watcher evaluations.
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

            return (
              <button
                key={entry.record_key}
                type="button"
                onClick={() => onSelect(entry.record_key)}
                className={`block w-full p-3.5 text-left transition-colors ${
                  selected
                    ? "border-l-2 border-l-slate-900 bg-slate-100/70"
                    : "hover:bg-slate-50"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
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
                      {inc.incident_id.slice(0, 13)}… · {formatUtcMinute(inc.observation_window.start)}–{formatUtcMinute(inc.observation_window.end)}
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
                        Rules Fallback
                      </span>
                    )}
                  </div>

                  {changeActions.length > 0 ? (
                    <span className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold text-amber-800">
                      <AlertCircle className="h-3 w-3" />
                      {changeActions.length} draft
                    </span>
                  ) : (
                    <span className="font-mono text-[10px] text-slate-400">observe</span>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
};
