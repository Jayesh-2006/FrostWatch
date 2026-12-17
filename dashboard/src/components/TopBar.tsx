import React, { useRef } from "react";
import {
  Activity,
  Database,
  FileUp,
  PauseCircle,
  Radio,
  RefreshCw,
  Shield,
} from "lucide-react";
import type { DataProvenance } from "../types/frostwatch";
import { formatUtcTime } from "../utils/formatters";

export type TelemetryPreset = "foundation" | "demo";

interface TopBarProps {
  workloadId: string;
  awsRegion: string;
  provenance: DataProvenance;
  telemetryPreset: TelemetryPreset;
  sourceLabel: string;
  lastUpdatedAt: string | null;
  liveApiConnected: boolean;
  livePolling: boolean;
  paused: boolean | null;
  onSelectPreset: (preset: TelemetryPreset) => void;
  onImportFile: (file: File) => void;
  onOpenLiveApi: () => void;
  onRefreshLive: () => void;
  onResetFixtures: () => void;
}

const PROVENANCE_BADGE: Record<
  DataProvenance,
  { text: string; classes: string; dot: string }
> = {
  saved_fixture: {
    text: "SAVED FIXTURES (OFFLINE REPLAY + CAPTURED AWS)",
    classes: "border-amber-400/40 bg-amber-950/50 text-amber-200",
    dot: "bg-amber-400",
  },
  captured_aws_snapshot: {
    text: "CAPTURED LIVE AWS SNAPSHOT (STATIC)",
    classes: "border-teal-400/40 bg-teal-950/50 text-teal-200",
    dot: "bg-teal-400",
  },
  imported_file: {
    text: "IMPORTED LOCAL ARTIFACT",
    classes: "border-indigo-400/40 bg-indigo-950/50 text-indigo-200",
    dot: "bg-indigo-400",
  },
  live_api: {
    text: "LIVE OPERATOR API",
    classes: "border-emerald-400/40 bg-emerald-950/50 text-emerald-200",
    dot: "bg-emerald-400 animate-pulse",
  },
};

export const TopBar: React.FC<TopBarProps> = ({
  workloadId,
  awsRegion,
  provenance,
  telemetryPreset,
  sourceLabel,
  lastUpdatedAt,
  liveApiConnected,
  livePolling,
  paused,
  onSelectPreset,
  onImportFile,
  onOpenLiveApi,
  onRefreshLive,
  onResetFixtures,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const badge = PROVENANCE_BADGE[provenance];

  return (
    <header className="sticky top-0 z-30 border-b border-slate-800 bg-slate-950 text-slate-100">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-md border border-teal-500/40 bg-teal-950 text-teal-300">
              <Shield className="h-4 w-4" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-sm font-semibold tracking-tight text-white">
                  Frostwatch Operations
                </h1>
                <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                  P1.0–P1.7 Contract v1
                </span>
              </div>
              <p className="font-mono text-[11px] text-slate-400">
                workload={workloadId} · region={awsRegion}
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] font-semibold tracking-wide ${badge.classes}`}
            title={sourceLabel}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${badge.dot}`} />
            {badge.text}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!liveApiConnected && (
            <div className="inline-flex items-center rounded-md border border-slate-700 bg-slate-900 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => onSelectPreset("foundation")}
                className={`rounded px-2.5 py-1 font-medium transition-colors ${
                  telemetryPreset === "foundation"
                    ? "bg-slate-700 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Foundation Capture (12m)
              </button>
              <button
                type="button"
                onClick={() => onSelectPreset("demo")}
                className={`rounded px-2.5 py-1 font-medium transition-colors ${
                  telemetryPreset === "demo"
                    ? "bg-slate-700 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Demo Smoke Capture (2m)
              </button>
            </div>
          )}

          <input
            ref={fileRef}
            type="file"
            accept=".json,.jsonl"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) {
                onImportFile(f);
                e.target.value = "";
              }
            }}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-500 hover:bg-slate-800"
          >
            <FileUp className="h-3.5 w-3.5 text-slate-400" />
            Import JSON / JSONL
          </button>

          {provenance === "imported_file" && (
            <button
              type="button"
              onClick={onResetFixtures}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              <Database className="h-3.5 w-3.5" />
              Reset Fixtures
            </button>
          )}

          <button
            type="button"
            onClick={onOpenLiveApi}
            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
              liveApiConnected
                ? "border-emerald-500/50 bg-emerald-950/60 text-emerald-200 hover:bg-emerald-900/60"
                : "border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-500 hover:bg-slate-800"
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
            {liveApiConnected ? "Live API Connected" : "Connect Live API"}
          </button>

          {liveApiConnected && (
            <button
              type="button"
              onClick={onRefreshLive}
              disabled={livePolling}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50"
              title="Poll operator API now"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${livePolling ? "animate-spin" : ""}`} />
            </button>
          )}

          <div
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900/80 px-2.5 py-1.5 font-mono text-[11px] text-slate-400"
            title="Kill switch control arrives in P1.12 Step Functions / Operator API"
          >
            {paused ? (
              <>
                <PauseCircle className="h-3.5 w-3.5 text-amber-400" />
                <span className="text-amber-300">Agents Paused</span>
              </>
            ) : (
              <>
                <Activity className="h-3.5 w-3.5 text-slate-400" />
                <span>Kill Switch: {liveApiConnected ? "Active" : "P1.12 Pending"}</span>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="border-t border-slate-800/80 bg-slate-900/70 px-4 py-1.5 text-[11px] text-slate-400 sm:px-6">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-2">
          <span>
            Active Source: <strong className="font-medium text-slate-200">{sourceLabel}</strong>
          </span>
          <span className="font-mono">
            {lastUpdatedAt ? `Captured / Polled: ${formatUtcTime(lastUpdatedAt)}` : "Offline contract workspace"}
          </span>
        </div>
      </div>
    </header>
  );
};
