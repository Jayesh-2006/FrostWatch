import React, { useCallback, useEffect, useState } from "react";
import { AlertCircle, X } from "lucide-react";
import { IncidentDetail } from "./components/IncidentDetail";
import { IncidentList } from "./components/IncidentList";
import { LiveApiModal } from "./components/LiveApiModal";
import { TelemetryCharts } from "./components/TelemetryCharts";
import { TopBar, type TelemetryPreset } from "./components/TopBar";
import { WorkloadOverview } from "./components/WorkloadOverview";
import {
  CAPTURED_DEMO_TELEMETRY,
  CAPTURED_FOUNDATION_TELEMETRY,
  SAVED_EVALUATION_ENTRIES,
  SAVED_WORKLOAD,
} from "./fixtures/savedFixtures";
import { fetchLiveOperatorSnapshot, parseImportedText } from "./services/dataLoader";
import type {
  DataProvenance,
  LiveApiConfig,
  TelemetryCapture,
  WatcherEvaluationEntry,
  WorkloadConfig,
} from "./types/frostwatch";

function pickDefaultSelection(entries: WatcherEvaluationEntry[]): string {
  const firstPlanned = entries.find((e) => e.incident?.state === "PLANNED");
  if (firstPlanned) return firstPlanned.record_key;
  const firstIncident = entries.find((e) => e.incident !== null);
  return firstIncident?.record_key ?? entries[0]?.record_key ?? "";
}

export const App: React.FC = () => {
  const envApiUrl = import.meta.env.VITE_OPERATOR_API_BASE_URL
    ? String(import.meta.env.VITE_OPERATOR_API_BASE_URL).trim()
    : "";
  const envWorkloadId = import.meta.env.VITE_WORKLOAD_ID
    ? String(import.meta.env.VITE_WORKLOAD_ID).trim()
    : SAVED_WORKLOAD.workload_id;

  const [provenance, setProvenance] = useState<DataProvenance>("saved_fixture");
  const [telemetryPreset, setTelemetryPreset] = useState<TelemetryPreset>("foundation");
  const [workload, setWorkload] = useState<WorkloadConfig>(SAVED_WORKLOAD);
  const [telemetry, setTelemetry] = useState<TelemetryCapture | null>(
    CAPTURED_FOUNDATION_TELEMETRY
  );
  const [evaluations, setEvaluations] = useState<WatcherEvaluationEntry[]>(
    SAVED_EVALUATION_ENTRIES
  );
  const [selectedKey, setSelectedKey] = useState<string>(() =>
    pickDefaultSelection(SAVED_EVALUATION_ENTRIES)
  );
  const [sourceLabel, setSourceLabel] = useState<string>(
    "Saved P1.6/P1.7 Evaluation (.local/intelligence-evidence-comparison.jsonl) + P1.4 AWS Capture (.local/foundation-live-telemetry.json)"
  );
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(
    CAPTURED_FOUNDATION_TELEMETRY.summary.coverage.collected_at ?? null
  );
  const [bannerError, setBannerError] = useState<string | null>(null);

  // Optional Live Operator API state
  const [liveModalOpen, setLiveModalOpen] = useState(false);
  const [liveConfig, setLiveConfig] = useState<LiveApiConfig>({
    baseUrl: envApiUrl,
    bearerToken: "",
    workloadId: envWorkloadId,
    pollIntervalMs: 30000,
  });
  const [liveConnected, setLiveConnected] = useState(false);
  const [livePolling, setLivePolling] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [paused, setPaused] = useState<boolean | null>(null);

  const handleSelectPreset = (preset: TelemetryPreset) => {
    if (liveConnected) return;
    setTelemetryPreset(preset);
    const chosen =
      preset === "foundation"
        ? CAPTURED_FOUNDATION_TELEMETRY
        : CAPTURED_DEMO_TELEMETRY;
    setTelemetry(chosen);
    setLastUpdatedAt(chosen.summary.coverage.collected_at ?? null);
    if (provenance !== "imported_file") {
      setSourceLabel(
        preset === "foundation"
          ? "Saved P1.6/P1.7 Evaluation + P1.4 Foundation AWS Capture (12m, 09:31Z–09:43Z)"
          : "Saved P1.6/P1.7 Evaluation + P1.4 Demo Smoke AWS Capture (2m, 09:41Z–09:43Z)"
      );
    }
  };

  const handleResetFixtures = () => {
    setLiveConnected(false);
    setPaused(null);
    setProvenance("saved_fixture");
    setWorkload(SAVED_WORKLOAD);
    setEvaluations(SAVED_EVALUATION_ENTRIES);
    setSelectedKey(pickDefaultSelection(SAVED_EVALUATION_ENTRIES));
    setTelemetryPreset("foundation");
    setTelemetry(CAPTURED_FOUNDATION_TELEMETRY);
    setLastUpdatedAt(CAPTURED_FOUNDATION_TELEMETRY.summary.coverage.collected_at ?? null);
    setSourceLabel(
      "Saved P1.6/P1.7 Evaluation (.local/intelligence-evidence-comparison.jsonl) + P1.4 AWS Capture (.local/foundation-live-telemetry.json)"
    );
    setBannerError(null);
  };

  const handleImportFile = async (file: File) => {
    setBannerError(null);
    try {
      const text = await file.text();
      const parsed = parseImportedText(text, file.name);
      setLiveConnected(false);
      setProvenance("imported_file");
      if (parsed.telemetry) {
        setTelemetry(parsed.telemetry);
        setLastUpdatedAt(parsed.telemetry.summary.coverage?.collected_at ?? new Date().toISOString());
      }
      if (parsed.evaluations.length > 0) {
        setEvaluations(parsed.evaluations);
        setSelectedKey(pickDefaultSelection(parsed.evaluations));
        setLastUpdatedAt(new Date().toISOString());
      }
      setSourceLabel(`Imported local file: ${parsed.sourceName}`);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Failed to import file.");
    }
  };

  const pollLiveOnce = useCallback(async (cfg: LiveApiConfig) => {
    setLivePolling(true);
    setLiveError(null);
    try {
      const snap = await fetchLiveOperatorSnapshot({
        baseUrl: cfg.baseUrl,
        workloadId: cfg.workloadId,
        bearerToken: cfg.bearerToken,
      });
      setLiveConnected(true);
      setProvenance("live_api");
      setPaused(snap.paused);
      if (snap.workload) setWorkload(snap.workload);
      if (snap.telemetry) setTelemetry(snap.telemetry);
      setEvaluations(snap.evaluations);
      setSelectedKey((prev) =>
        snap.evaluations.some((e) => e.record_key === prev)
          ? prev
          : pickDefaultSelection(snap.evaluations)
      );
      setLastUpdatedAt(snap.fetchedAt);
      setSourceLabel(`Live Operator API (${cfg.baseUrl})`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to connect to Operator API.";
      setLiveError(msg);
      throw err;
    } finally {
      setLivePolling(false);
    }
  }, []);

  const handleConnectLive = async (cfg: LiveApiConfig) => {
    setLiveConfig(cfg);
    await pollLiveOnce(cfg);
    setLiveModalOpen(false);
  };

  useEffect(() => {
    if (!liveConnected || !liveConfig.baseUrl) return;
    const id = window.setInterval(() => {
      void pollLiveOnce(liveConfig).catch(() => {
        // Keep last observed data visible and show connection banner if polling drops.
        setBannerError(`Live polling error from ${liveConfig.baseUrl}. Retrying on interval.`);
      });
    }, liveConfig.pollIntervalMs);
    return () => window.clearInterval(id);
  }, [liveConnected, liveConfig, pollLiveOnce]);

  const selectedEntry =
    evaluations.find((e) => e.record_key === selectedKey) ?? evaluations[0] ?? null;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <TopBar
        workloadId={workload.workload_id}
        awsRegion={workload.aws_region}
        provenance={provenance}
        telemetryPreset={telemetryPreset}
        sourceLabel={sourceLabel}
        lastUpdatedAt={lastUpdatedAt}
        liveApiConnected={liveConnected}
        livePolling={livePolling}
        paused={paused}
        onSelectPreset={handleSelectPreset}
        onImportFile={handleImportFile}
        onOpenLiveApi={() => setLiveModalOpen(true)}
        onRefreshLive={() => void pollLiveOnce(liveConfig)}
        onResetFixtures={handleResetFixtures}
      />

      {bannerError && (
        <div className="border-b border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-900 sm:px-6">
          <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{bannerError}</span>
            </div>
            <button
              type="button"
              onClick={() => setBannerError(null)}
              className="rounded p-1 hover:bg-red-100"
              aria-label="Dismiss error"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-[1600px] space-y-5 px-4 py-5 sm:px-6">
        <WorkloadOverview
          workload={workload}
          telemetry={telemetry}
          evaluations={evaluations}
          provenance={provenance}
        />

        <TelemetryCharts
          telemetry={telemetry}
          selectedIncident={selectedEntry?.incident ?? null}
          selectedScenario={selectedEntry?.scenario}
          provenance={provenance}
        />

        <section
          aria-label="Incident investigation workspace"
          className="grid grid-cols-1 gap-5 lg:grid-cols-12"
        >
          <div className="lg:col-span-4">
            <IncidentList
              entries={evaluations}
              selectedKey={selectedEntry?.record_key ?? ""}
              onSelect={setSelectedKey}
            />
          </div>
          <div className="lg:col-span-8">
            <IncidentDetail entry={selectedEntry} />
          </div>
        </section>
      </main>

      <LiveApiModal
        open={liveModalOpen}
        connected={liveConnected}
        initialConfig={liveConfig}
        error={liveError}
        connecting={livePolling}
        onClose={() => {
          setLiveModalOpen(false);
          setLiveError(null);
        }}
        onConnect={handleConnectLive}
        onDisconnect={handleResetFixtures}
      />
    </div>
  );
};

export default App;
