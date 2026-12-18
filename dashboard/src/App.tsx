import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, X } from "lucide-react";
import { IncidentDetail } from "./components/IncidentDetail";
import { IncidentList } from "./components/IncidentList";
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
  MIN_POLL_INTERVAL_MS,
  OperatorApiError,
  fetchLiveIncidentDetail,
  fetchLiveOperatorSnapshot,
  parseImportedText,
  submitOperatorDecision,
  toggleWorkloadPause,
} from "./services/dataLoader";
import type {
  DataProvenance,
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
          "Isolated Response Lifecycle Replay (frostwatch.response.Response â€” NOT Live AWS)",
      };
    case "baseline_eval":
      return {
        entries: SAVED_EVALUATION_ENTRIES,
        provenance: "saved_fixture",
        label:
          "Saved Analyst Baseline (.local/intelligence-evidence-comparison.jsonl) + Captured AWS Telemetry",
      };
    case "sandbox_eval":
    default:
      return {
        entries: SAVED_REFINEMENT_ENTRIES,
        provenance: "saved_fixture",
        label:
          "Saved Sandbox Evaluation (.local/refinement-micro.jsonl) + Captured AWS Telemetry",
      };
  }
}

const liveConfig = {
  baseUrl: "/operator",
  workloadId: SAVED_WORKLOAD.workload_id,
  pollIntervalMs: MIN_POLL_INTERVAL_MS,
};

export const App: React.FC = () => {
  const [dataset, setDataset] = useState<FixtureDataset>("sandbox_eval");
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
    getDatasetState("sandbox_eval").label
  );
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(
    CAPTURED_FOUNDATION_TELEMETRY.summary.coverage.collected_at ?? null
  );
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerNotice, setBannerNotice] = useState<string | null>(null);

  // The local operator backend uses the existing AWS session.

  const [sessionExpired, setSessionExpired] = useState(false);
  const [liveConnected, setLiveConnected] = useState(false);
  const [livePolling, setLivePolling] = useState(false);
  const [paused, setPaused] = useState<boolean | null>(null);
  const [liveApplyEnabled, setLiveApplyEnabled] = useState<boolean | null>(null);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const connectionGeneration = useRef(0);
  const pollInFlight = useRef<number | null>(null);

  const restoreFixturesView = useCallback((noticeMessage: string | null = null) => {
    connectionGeneration.current += 1;
    setLivePolling(false);
    setLiveConnected(false);
    setSessionExpired(false);
    setPaused(null);
    setLiveApplyEnabled(null);
    setWorkload(SAVED_WORKLOAD);
    setTelemetryPreset("foundation");
    setTelemetry(CAPTURED_FOUNDATION_TELEMETRY);
    setLastUpdatedAt(CAPTURED_FOUNDATION_TELEMETRY.summary.coverage.collected_at ?? null);
    const resolved = getDatasetState("sandbox_eval");
    setDataset("sandbox_eval");
    setProvenance(resolved.provenance);
    setEvaluations(resolved.entries);
    setSelectedKey(pickDefaultSelection(resolved.entries));
    setSourceLabel(resolved.label);
    setBannerError(null);
    setDecisionError(null);
    setBannerNotice(noticeMessage);
  }, []);

  const handleConnectionFailure = useCallback((reason: string) => {
    connectionGeneration.current += 1;
    setLivePolling(false);
    setSessionExpired(true);
    setBannerError(reason);
  }, []);

  const pollLiveOnce = useCallback(
    async () => {
      const generation = connectionGeneration.current;
      if (pollInFlight.current === generation) return;
      pollInFlight.current = generation;
      setLivePolling(true);
      try {
        const snap = await fetchLiveOperatorSnapshot({
          baseUrl: liveConfig.baseUrl,
          workloadId: liveConfig.workloadId,
        });
        if (connectionGeneration.current !== generation) return;
        setLiveConnected(true);
        setSessionExpired(false);
        setProvenance("live_api");
        setPaused(snap.paused);
        setLiveApplyEnabled(snap.liveApplyEnabled);
        if (snap.workload) setWorkload(snap.workload);
        setTelemetry(snap.telemetry);
        setEvaluations(snap.evaluations);
        setSelectedKey((prev) =>
          snap.evaluations.some((e) => e.record_key === prev)
            ? prev
            : pickDefaultSelection(snap.evaluations)
        );
        setLastUpdatedAt(snap.fetchedAt);
        setSourceLabel("Live AWS · Local Operator");
        setBannerError(null);
        setBannerNotice(null);
      } catch (err) {
        if (connectionGeneration.current !== generation) return;
        if (err instanceof OperatorApiError && err.isAuthFailure) {
          handleConnectionFailure(
            `AWS session unavailable (HTTP 401): ${err.message}. Live polling stopped.`
          );
          throw err;
        }
        const msg = err instanceof Error ? err.message : "Failed to connect to Operator API.";
        if (err instanceof OperatorApiError && err.isPermissionDenied) {
          // Stop recurring unauthorized read polls while preserving identity for troubleshooting.
          setLiveConnected(false);
          setBannerError(`Access denied (HTTP 403): ${msg}`);
        }
        throw err;
      } finally {
        if (pollInFlight.current === generation) pollInFlight.current = null;
        if (connectionGeneration.current === generation) setLivePolling(false);
      }
    },
    [handleConnectionFailure]
  );

  const handleSelectDataset = (nextDataset: FixtureDataset) => {
    if (liveConnected) return;
    const resolved = getDatasetState(nextDataset);
    setDataset(nextDataset);
    setProvenance(resolved.provenance);
    setEvaluations(resolved.entries);
    setSelectedKey(pickDefaultSelection(resolved.entries));
    setSourceLabel(resolved.label);
    setBannerError(null);
    setBannerNotice(null);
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

  const handleImportFile = async (file: File) => {
    setBannerError(null);
    setBannerNotice(null);
    setDecisionError(null);
    try {
      const text = await file.text();
      const parsed = parseImportedText(text, file.name);
      connectionGeneration.current += 1;
      setLivePolling(false);
      setLiveConnected(false);
      setSessionExpired(false);
      setPaused(null);
      setLiveApplyEnabled(null);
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

  const handleConnect = () => {
    connectionGeneration.current += 1;
    setSessionExpired(false);
    void pollLiveOnce().catch((err) => {
      setBannerError(err instanceof Error ? err.message : "Local operator unavailable. Start the local backend first.");
    });
  };

  // Poll at >= 30s intervals only while connected, unexpired, and tab is visible.
  useEffect(() => {
    if (!liveConnected || sessionExpired) {
      return;
    }
    const intervalMs = Math.max(MIN_POLL_INTERVAL_MS, liveConfig.pollIntervalMs);

    const runPoll = () => {
      if (document.hidden) return;
      void pollLiveOnce().catch((err) => {
        if (err instanceof OperatorApiError && (err.isAuthFailure || err.isPermissionDenied)) {
          return;
        }
        setBannerError(
          err instanceof Error
            ? `Live polling error from ${liveConfig.baseUrl}: ${err.message}`
            : `Live polling error from ${liveConfig.baseUrl}.`
        );
      });
    };

    const id = window.setInterval(runPoll, intervalMs);
    const onVisibility = () => {
      if (!document.hidden) {
        runPoll();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [liveConnected, sessionExpired, pollLiveOnce]);

  const selectedEntry =
    evaluations.find((e) => e.record_key === selectedKey) ?? evaluations[0] ?? null;

  // Refresh detailed incident projection on selection in live mode; surface 401/403/409 errors honestly.
  useEffect(() => {
    const incidentId = selectedEntry?.incident?.incident_id;
    if (
      !liveConnected ||
      sessionExpired ||
      !incidentId ||
      selectedEntry.provenance !== "live_api"
    ) {
      return;
    }
    let cancelled = false;
    void fetchLiveIncidentDetail({
      baseUrl: liveConfig.baseUrl,
      incidentId,
    })
      .then((fresh) => {
        if (cancelled) return;
        setEvaluations((prev) =>
          prev.map((row) =>
            row.record_key === selectedEntry.record_key ? { ...row, incident: fresh } : row
          )
        );
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof OperatorApiError && err.isAuthFailure) {
          handleConnectionFailure(
            `AWS session rejected while loading incident detail (HTTP 401): ${err.message}`
          );
          return;
        }
        if (err instanceof Error) {
          setDecisionError(err.message);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    liveConnected,
    sessionExpired,
    selectedEntry?.record_key,
    selectedEntry?.provenance,
    selectedEntry?.incident?.incident_id,
    liveConfig.baseUrl,
    handleConnectionFailure,
  ]);

  const handleOperatorDecision = async (
    incidentId: string,
    proposalDigest: string,
    decision: "approve" | "reject"
  ) => {
    if (!liveConnected || sessionExpired) return;
    const generation = connectionGeneration.current;
    setDecisionBusy(true);
    setDecisionError(null);
    try {
      const updated = await submitOperatorDecision({
        baseUrl: liveConfig.baseUrl,
        incidentId,
        proposalDigest,
        decision,
        });
      if (connectionGeneration.current !== generation) return;
      if (updated) {
        setEvaluations((prev) =>
          prev.map((row) =>
            row.incident?.incident_id === incidentId ? { ...row, incident: updated } : row
          )
        );
      }
      await pollLiveOnce();
    } catch (err) {
      if (connectionGeneration.current !== generation) return;
      if (err instanceof OperatorApiError && err.isAuthFailure) {
        handleConnectionFailure(`Decision rejected (HTTP 401): ${err.message}`);
        return;
      }
      const msg =
        err instanceof Error ? err.message : "Failed to submit authenticated operator decision.";
      setDecisionError(msg);
      if (err instanceof OperatorApiError && err.isConflict) {
        await pollLiveOnce().catch(() => {});
      }
    } finally {
      setDecisionBusy(false);
    }
  };

  const handleTogglePause = async () => {
    if (!liveConnected || sessionExpired) return;
    const generation = connectionGeneration.current;
    setPauseBusy(true);
    setBannerError(null);
    try {
      const nextPaused = !(paused ?? false);
      const res = await toggleWorkloadPause({
        baseUrl: liveConfig.baseUrl,
        workloadId: liveConfig.workloadId,
        paused: nextPaused,
        });
      if (connectionGeneration.current !== generation) return;
      setPaused(res.paused);
    } catch (err) {
      if (connectionGeneration.current !== generation) return;
      if (err instanceof OperatorApiError && err.isAuthFailure) {
        handleConnectionFailure(`Pause request rejected (HTTP 401): ${err.message}`);
        return;
      }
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
        sessionExpired={sessionExpired}
        operatorRole={liveConnected ? "operator" : null}
        liveApplyEnabled={liveApplyEnabled}
        livePolling={livePolling}
        pauseBusy={pauseBusy}
        paused={paused}
        onSelectDataset={handleSelectDataset}
        onSelectPreset={handleSelectPreset}
        onImportFile={handleImportFile}
        onOpenLiveApi={handleConnect}
        onRefreshLive={() => void pollLiveOnce().catch(() => {})}
        onTogglePause={() => void handleTogglePause()}
        onLogout={() => restoreFixturesView("Disconnected from local operator.")}
        onResetFixtures={() => restoreFixturesView(null)}
      />

      {bannerNotice && !bannerError && (
        <div className="border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-950 sm:px-6">
          <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
              <span>{bannerNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setBannerNotice(null)}
              className="rounded p-1 hover:bg-emerald-100"
              aria-label="Dismiss notice"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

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
            liveApplyEnabled={liveApplyEnabled}
          paused={paused}
          sessionExpired={sessionExpired}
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
              provenance={provenance}
              onSelect={(key) => {
                setSelectedKey(key);
                setDecisionError(null);
              }}
            />
          </div>
          <div className="lg:col-span-8">
            <IncidentDetail
              entry={selectedEntry}
              provenance={provenance}
              localOperatorConnected={liveConnected}
              operatorRole={liveConnected ? "operator" : null}
              liveApplyEnabled={liveApplyEnabled}
              workloadPaused={paused}
              sessionExpired={sessionExpired}
              decisionBusy={decisionBusy}
              decisionError={decisionError}
              onOperatorDecision={handleOperatorDecision}
            />
          </div>
        </section>
      </main>

    </div>
  );
};

export default App;
