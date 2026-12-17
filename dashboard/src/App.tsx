import React, { useCallback, useEffect, useState } from "react";
import { AlertCircle, X } from "lucide-react";
import { IncidentDetail } from "./components/IncidentDetail";
import { IncidentList } from "./components/IncidentList";
import { LiveApiModal } from "./components/LiveApiModal";
import { TelemetryCharts } from "./components/TelemetryCharts";
import {
  TopBar,
  type FixtureDataset,
  type TelemetryPreset,
} from "./components/TopBar";
import { WorkloadOverview } from "./components/WorkloadOverview";
import {
  CAPTURED_DEMO_TELEMETRY,
  CAPTURED_FOUNDATION_TELEMETRY,
  MOCK_LIFECYCLE_ENTRIES,
  SAVED_EVALUATION_ENTRIES,
  SAVED_REFINEMENT_ENTRIES,
  SAVED_WORKLOAD,
} from "./fixtures/savedFixtures";
import {
  fetchLiveIncidentDetail,
  fetchLiveOperatorSnapshot,
  parseImportedText,
  submitOperatorDecision,
  toggleWorkloadPause,
} from "./services/dataLoader";
import type {
  DataProvenance,
  LiveApiConfig,
  TelemetryCapture,
  WatcherEvaluationEntry,
  WorkloadConfig,
} from "./types/frostwatch";

function pickDefaultSelection(entries: WatcherEvaluationEntry[]): string {
  const priority = entries.find(
    (e) =>
      e.incident &&
      ["NEEDS_REVIEW", "PENDING_APPROVAL", "PLANNED"].includes(e.incident.state)
  );
  if (priority) return priority.record_key;
  const firstIncident = entries.find((e) => e.incident !== null);
  return firstIncident?.record_key ?? entries[0]?.record_key ?? "";
}

function getDatasetState(dataset: FixtureDataset): {
  entries: WatcherEvaluationEntry[];
  provenance: DataProvenance;
  label: string;
} {
  switch (dataset) {
    case "mock_lifecycle":
      return {
        entries: MOCK_LIFECYCLE_ENTRIES,
        provenance: "mock_lifecycle_replay",
        label:
          "Isolated P1.9–P1.11 Mock Lifecycle Replay (frostwatch.response.Response — NOT Live AWS)",
      };
    case "p16_baseline":
      return {
        entries: SAVED_EVALUATION_ENTRIES,
        provenance: "saved_fixture",
        label:
          "Saved P1.6/P1.7 Baseline (.local/intelligence-evidence-comparison.jsonl) + Captured AWS Telemetry",
      };
    case "p18_refinement":
    default:
      return {
        entries: SAVED_REFINEMENT_ENTRIES,
        provenance: "saved_fixture",
        label:
          "Saved P1.8 Evaluation + Sandbox (.local/refinement-micro.jsonl) + Captured AWS Telemetry",
      };
  }
}

export const App: React.FC = () => {
  const envApiUrl = import.meta.env.VITE_OPERATOR_API_BASE_URL
    ? String(import.meta.env.VITE_OPERATOR_API_BASE_URL).trim()
    : "";
  const envWorkloadId = import.meta.env.VITE_WORKLOAD_ID
    ? String(import.meta.env.VITE_WORKLOAD_ID).trim()
    : SAVED_WORKLOAD.workload_id;

  const [dataset, setDataset] = useState<FixtureDataset>("p18_refinement");
  const [provenance, setProvenance] = useState<DataProvenance>("saved_fixture");
  const [telemetryPreset, setTelemetryPreset] = useState<TelemetryPreset>("foundation");
  const [workload, setWorkload] = useState<WorkloadConfig>(SAVED_WORKLOAD);
  const [telemetry, setTelemetry] = useState<TelemetryCapture | null>(
    CAPTURED_FOUNDATION_TELEMETRY
  );
  const [evaluations, setEvaluations] = useState<WatcherEvaluationEntry[]>(
    SAVED_REFINEMENT_ENTRIES
  );
  const [selectedKey, setSelectedKey] = useState<string>(() =>
    pickDefaultSelection(SAVED_REFINEMENT_ENTRIES)
  );
  const [sourceLabel, setSourceLabel] = useState<string>(
    getDatasetState("p18_refinement").label
  );
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(
    CAPTURED_FOUNDATION_TELEMETRY.summary.coverage.collected_at ?? null
  );
  const [bannerError, setBannerError] = useState<string | null>(null);

  // Authenticated Live Operator API state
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
  const [pauseBusy, setPauseBusy] = useState(false);
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);

  const handleSelectDataset = (nextDataset: FixtureDataset) => {
    if (liveConnected) return;
    const resolved = getDatasetState(nextDataset);
    setDataset(nextDataset);
    setProvenance(resolved.provenance);
    setEvaluations(resolved.entries);
    setSelectedKey(pickDefaultSelection(resolved.entries));
    setSourceLabel(resolved.label);
    setBannerError(null);
    setDecisionError(null);
  };

  const handleSelectPreset = (preset: TelemetryPreset) => {
    if (liveConnected) return;
    setTelemetryPreset(preset);
    const chosen =
      preset === "foundation"
        ? CAPTURED_FOUNDATION_TELEMETRY
        : CAPTURED_DEMO_TELEMETRY;
    setTelemetry(chosen);
    setLastUpdatedAt(chosen.summary.coverage.collected_at ?? null);
  };

  const handleResetFixtures = () => {
    setLiveConnected(false);
    setPaused(null);
    setWorkload(SAVED_WORKLOAD);
    setTelemetryPreset("foundation");
    setTelemetry(CAPTURED_FOUNDATION_TELEMETRY);
    setLastUpdatedAt(CAPTURED_FOUNDATION_TELEMETRY.summary.coverage.collected_at ?? null);
    const resolved = getDatasetState("p18_refinement");
    setDataset("p18_refinement");
    setProvenance(resolved.provenance);
    setEvaluations(resolved.entries);
    setSelectedKey(pickDefaultSelection(resolved.entries));
    setSourceLabel(resolved.label);
    setBannerError(null);
    setDecisionError(null);
  };

  const handleImportFile = async (file: File) => {
    setBannerError(null);
    setDecisionError(null);
    try {
      const text = await file.text();
      const parsed = parseImportedText(text, file.name);
      setLiveConnected(false);
      setProvenance("imported_file");
      if (parsed.telemetry) {
        setTelemetry(parsed.telemetry);
        setLastUpdatedAt(
          parsed.telemetry.summary.coverage?.collected_at ?? new Date().toISOString()
        );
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
        setBannerError(`Live polling error from ${liveConfig.baseUrl}. Retrying on interval.`);
      });
    }, liveConfig.pollIntervalMs);
    return () => window.clearInterval(id);
  }, [liveConnected, liveConfig, pollLiveOnce]);

  const selectedEntry =
    evaluations.find((e) => e.record_key === selectedKey) ?? evaluations[0] ?? null;

  // When connected to Live API and selecting an incident, optionally refresh GET /incidents/{id}
  useEffect(() => {
    const incidentId = selectedEntry?.incident?.incident_id;
    if (!liveConnected || !incidentId || selectedEntry.provenance !== "live_api") return;
    let cancelled = false;
    void fetchLiveIncidentDetail({
      baseUrl: liveConfig.baseUrl,
      incidentId,
      bearerToken: liveConfig.bearerToken,
    })
      .then((fresh) => {
        if (cancelled) return;
        setEvaluations((prev) =>
          prev.map((row) =>
            row.record_key === selectedEntry.record_key ? { ...row, incident: fresh } : row
          )
        );
      })
      .catch(() => {
        // Keep list summary intact if detail endpoint lags or is unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, [liveConnected, selectedEntry?.record_key, liveConfig.baseUrl, liveConfig.bearerToken]);

  const handleOperatorDecision = async (
    incidentId: string,
    proposalDigest: string,
    decision: "approve" | "reject"
  ) => {
    if (!liveConnected) return;
    setDecisionBusy(true);
    setDecisionError(null);
    try {
      const updated = await submitOperatorDecision({
        baseUrl: liveConfig.baseUrl,
        incidentId,
        proposalDigest,
        decision,
        bearerToken: liveConfig.bearerToken,
      });
      if (updated) {
        setEvaluations((prev) =>
          prev.map((row) =>
            row.incident?.incident_id === incidentId ? { ...row, incident: updated } : row
          )
        );
      }
      await pollLiveOnce(liveConfig);
    } catch (err) {
      setDecisionError(
        err instanceof Error ? err.message : "Failed to submit authenticated operator decision."
      );
    } finally {
      setDecisionBusy(false);
    }
  };

  const handleTogglePause = async () => {
    if (!liveConnected) return;
    setPauseBusy(true);
    setBannerError(null);
    try {
      const nextPaused = !(paused ?? false);
      const res = await toggleWorkloadPause({
        baseUrl: liveConfig.baseUrl,
        workloadId: liveConfig.workloadId,
        paused: nextPaused,
        bearerToken: liveConfig.bearerToken,
      });
      setPaused(res.paused);
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : "Failed to update workload pause state.");
    } finally {
      setPauseBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <TopBar
        workloadId={workload.workload_id}
        awsRegion={workload.aws_region}
        provenance={provenance}
        dataset={dataset}
        telemetryPreset={telemetryPreset}
        sourceLabel={sourceLabel}
        lastUpdatedAt={lastUpdatedAt}
        liveApiConnected={liveConnected}
        liveHasToken={Boolean(liveConfig.bearerToken.trim())}
        livePolling={livePolling}
        pauseBusy={pauseBusy}
        paused={paused}
        onSelectDataset={handleSelectDataset}
        onSelectPreset={handleSelectPreset}
        onImportFile={handleImportFile}
        onOpenLiveApi={() => setLiveModalOpen(true)}
        onRefreshLive={() => void pollLiveOnce(liveConfig)}
        onTogglePause={() => void handleTogglePause()}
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
              onSelect={(key) => {
                setSelectedKey(key);
                setDecisionError(null);
              }}
            />
          </div>
          <div className="lg:col-span-8">
            <IncidentDetail
              entry={selectedEntry}
              liveHasToken={Boolean(liveConfig.bearerToken.trim())}
              decisionBusy={decisionBusy}
              decisionError={decisionError}
              onOperatorDecision={handleOperatorDecision}
            />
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
