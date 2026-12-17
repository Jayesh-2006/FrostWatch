import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, X } from "lucide-react";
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
  beginCognitoPkceRedirect,
  clearPendingPkceState,
  completeCognitoCallbackIfPresent,
  resolveCognitoUrls,
  revokeCognitoRefreshToken,
} from "./services/cognitoAuth";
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
  AuthSession,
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
          "Isolated Response Lifecycle Replay (frostwatch.response.Response — NOT Live AWS)",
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

function readInitialLiveConfig(): LiveApiConfig {
  const envApiUrl = import.meta.env.VITE_OPERATOR_API_BASE_URL
    ? String(import.meta.env.VITE_OPERATOR_API_BASE_URL).trim()
    : "";
  const envWorkloadId = import.meta.env.VITE_WORKLOAD_ID
    ? String(import.meta.env.VITE_WORKLOAD_ID).trim()
    : SAVED_WORKLOAD.workload_id;
  const envLoginUrl = import.meta.env.VITE_COGNITO_LOGIN_URL
    ? String(import.meta.env.VITE_COGNITO_LOGIN_URL).trim()
    : "";
  const envTokenUrl = import.meta.env.VITE_COGNITO_TOKEN_URL
    ? String(import.meta.env.VITE_COGNITO_TOKEN_URL).trim()
    : "";
  const envClientId = import.meta.env.VITE_COGNITO_CLIENT_ID
    ? String(import.meta.env.VITE_COGNITO_CLIENT_ID).trim()
    : "";
  const envRedirectUri = import.meta.env.VITE_COGNITO_REDIRECT_URI
    ? String(import.meta.env.VITE_COGNITO_REDIRECT_URI).trim()
    : `${window.location.origin}/`;

  const resolved = resolveCognitoUrls(envLoginUrl, envTokenUrl);
  return {
    baseUrl: envApiUrl,
    workloadId: envWorkloadId || "frosty-finds",
    pollIntervalMs: MIN_POLL_INTERVAL_MS,
    cognito: {
      loginUrl: resolved.loginUrl,
      tokenUrl: resolved.tokenUrl,
      clientId: envClientId,
      redirectUri: envRedirectUri,
    },
  };
}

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

  // Authenticated Live Cognito + Operator API state (in-memory only)
  const [liveModalOpen, setLiveModalOpen] = useState(false);
  const [liveConfig, setLiveConfig] = useState<LiveApiConfig>(readInitialLiveConfig);
  const [authSession, setAuthSession] = useState<AuthSession | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [liveConnected, setLiveConnected] = useState(false);
  const [livePolling, setLivePolling] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [paused, setPaused] = useState<boolean | null>(null);
  const [liveApplyEnabled, setLiveApplyEnabled] = useState<boolean | null>(null);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const callbackExchange = useRef<ReturnType<typeof completeCognitoCallbackIfPresent> | null>(null);
  const connectionGeneration = useRef(0);
  const pollInFlight = useRef<number | null>(null);

  const restoreFixturesView = useCallback((noticeMessage: string | null = null) => {
    connectionGeneration.current += 1;
    setLivePolling(false);
    setLiveConnected(false);
    setSessionExpired(false);
    setAuthSession(null);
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
    setLiveError(null);
    setBannerNotice(noticeMessage);
  }, []);

  const handleAuthExpiry = useCallback((reason: string) => {
    connectionGeneration.current += 1;
    setLivePolling(false);
    setSessionExpired(true);
    setAuthSession((prev) =>
      prev ? { ...prev, accessToken: "", refreshToken: null } : null
    );
    setBannerError(reason);
    setLiveError(reason);
  }, []);

  const pollLiveOnce = useCallback(
    async (cfg: LiveApiConfig, session: AuthSession | null) => {
      if (!session?.accessToken) {
        handleAuthExpiry("No active Cognito access token. Sign in again to poll the Operator API.");
        return;
      }
      if (session.expiresAtMs !== null && Date.now() >= session.expiresAtMs) {
        handleAuthExpiry("Cognito access token expired. Re-authenticate to resume live polling.");
        return;
      }

      const generation = connectionGeneration.current;
      if (pollInFlight.current === generation) return;
      pollInFlight.current = generation;
      setLivePolling(true);
      setLiveError(null);
      try {
        const snap = await fetchLiveOperatorSnapshot({
          baseUrl: cfg.baseUrl,
          workloadId: cfg.workloadId,
          bearerToken: session.accessToken,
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
        setSourceLabel(`Live Operator API (${cfg.baseUrl})`);
        setBannerError(null);
        setBannerNotice(null);
      } catch (err) {
        if (connectionGeneration.current !== generation) return;
        if (err instanceof OperatorApiError && err.isAuthFailure) {
          handleAuthExpiry(
            `Authentication failed (HTTP 401): ${err.message}. Live polling stopped.`
          );
          throw err;
        }
        const msg = err instanceof Error ? err.message : "Failed to connect to Operator API.";
        setLiveError(msg);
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
    [handleAuthExpiry]
  );

  // Handle Cognito Authorization Code + PKCE redirect callback once on load.
  useEffect(() => {
    let active = true;
    const generation = connectionGeneration.current;
    // Strict Mode replays the effect. Both runs must observe the same one-time exchange.
    callbackExchange.current ??= completeCognitoCallbackIfPresent({
      search: window.location.search,
      onCleanUrl: () => {
        window.history.replaceState({}, document.title, window.location.pathname || "/");
      },
    });
    void callbackExchange.current
      .then(async (outcome) => {
        if (!active) return;
        callbackExchange.current = null;
        if (connectionGeneration.current !== generation) return;
        if (!outcome.handled || !outcome.session || !outcome.pendingConfig) return;
        const nextConfig: LiveApiConfig = {
          baseUrl: outcome.pendingConfig.apiBaseUrl,
          workloadId: outcome.pendingConfig.workloadId,
          pollIntervalMs: Math.max(MIN_POLL_INTERVAL_MS, outcome.pendingConfig.pollIntervalMs),
          cognito: outcome.pendingConfig.cognito,
        };
        setLiveConfig(nextConfig);
        setAuthSession(outcome.session);
        setSessionExpired(false);
        await pollLiveOnce(nextConfig, outcome.session).catch(() => {
          setLiveModalOpen(true);
        });
      })
      .catch((err) => {
        if (!active) return;
        callbackExchange.current = null;
        if (connectionGeneration.current !== generation) return;
        const msg = err instanceof Error ? err.message : "Cognito sign-in callback failed.";
        setLiveError(msg);
        setBannerError(msg);
        setLiveModalOpen(true);
      });
    return () => {
      active = false;
    };
  }, [pollLiveOnce]);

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
      setAuthSession(null);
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

  const handleStartPkceLogin = async (cfg: LiveApiConfig) => {
    const normalized: LiveApiConfig = {
      ...cfg,
      pollIntervalMs: Math.max(MIN_POLL_INTERVAL_MS, cfg.pollIntervalMs),
    };
    setLiveConfig(normalized);
    setLiveError(null);
    await beginCognitoPkceRedirect({
      apiBaseUrl: normalized.baseUrl,
      workloadId: normalized.workloadId,
      pollIntervalMs: normalized.pollIntervalMs,
      cognito: normalized.cognito,
    });
  };

  const handleConnectWithToken = async (cfg: LiveApiConfig, session: AuthSession) => {
    const normalized: LiveApiConfig = {
      ...cfg,
      pollIntervalMs: Math.max(MIN_POLL_INTERVAL_MS, cfg.pollIntervalMs),
    };
    connectionGeneration.current += 1;
    setLiveConfig(normalized);
    setAuthSession(session);
    setSessionExpired(false);
    await pollLiveOnce(normalized, session);
    setLiveModalOpen(false);
  };

  const handleLogout = async () => {
    clearPendingPkceState();
    setLiveModalOpen(false);
    restoreFixturesView("Signed out. In-memory Cognito session cleared.");
    await revokeCognitoRefreshToken({
      tokenUrl: liveConfig.cognito.tokenUrl,
      clientId: authSession?.clientId || liveConfig.cognito.clientId,
      refreshToken: authSession?.refreshToken,
    });
  };

  // Monitor token expiry precisely in browser memory and halt polling immediately when expired.
  useEffect(() => {
    if (!authSession?.expiresAtMs || !authSession.accessToken) return;
    const msLeft = authSession.expiresAtMs - Date.now();
    if (msLeft <= 0) {
      handleAuthExpiry("Cognito access token expired. Sign in again to resume live monitoring.");
      return;
    }
    const timer = window.setTimeout(() => {
      handleAuthExpiry("Cognito access token expired. Sign in again to resume live monitoring.");
    }, msLeft + 250);
    return () => window.clearTimeout(timer);
  }, [authSession, handleAuthExpiry]);

  // Poll at >= 30s intervals only while connected, unexpired, and tab is visible.
  useEffect(() => {
    if (!liveConnected || sessionExpired || !liveConfig.baseUrl || !authSession?.accessToken) {
      return;
    }
    const intervalMs = Math.max(MIN_POLL_INTERVAL_MS, liveConfig.pollIntervalMs);

    const runPoll = () => {
      if (document.hidden) return;
      void pollLiveOnce(liveConfig, authSession).catch((err) => {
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
  }, [liveConnected, sessionExpired, liveConfig, authSession, pollLiveOnce]);

  const selectedEntry =
    evaluations.find((e) => e.record_key === selectedKey) ?? evaluations[0] ?? null;

  // Refresh detailed incident projection on selection in live mode; surface 401/403/409 errors honestly.
  useEffect(() => {
    const incidentId = selectedEntry?.incident?.incident_id;
    if (
      !liveConnected ||
      sessionExpired ||
      !incidentId ||
      selectedEntry.provenance !== "live_api" ||
      !authSession?.accessToken
    ) {
      return;
    }
    let cancelled = false;
    void fetchLiveIncidentDetail({
      baseUrl: liveConfig.baseUrl,
      incidentId,
      bearerToken: authSession.accessToken,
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
          handleAuthExpiry(
            `Session rejected while loading incident detail (HTTP 401): ${err.message}`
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
    authSession?.accessToken,
    handleAuthExpiry,
  ]);

  const handleOperatorDecision = async (
    incidentId: string,
    proposalDigest: string,
    decision: "approve" | "reject"
  ) => {
    if (!liveConnected || sessionExpired || !authSession?.accessToken) return;
    const generation = connectionGeneration.current;
    setDecisionBusy(true);
    setDecisionError(null);
    try {
      const updated = await submitOperatorDecision({
        baseUrl: liveConfig.baseUrl,
        incidentId,
        proposalDigest,
        decision,
        bearerToken: authSession.accessToken,
      });
      if (connectionGeneration.current !== generation) return;
      if (updated) {
        setEvaluations((prev) =>
          prev.map((row) =>
            row.incident?.incident_id === incidentId ? { ...row, incident: updated } : row
          )
        );
      }
      await pollLiveOnce(liveConfig, authSession);
    } catch (err) {
      if (connectionGeneration.current !== generation) return;
      if (err instanceof OperatorApiError && err.isAuthFailure) {
        handleAuthExpiry(`Decision rejected (HTTP 401): ${err.message}`);
        return;
      }
      const msg =
        err instanceof Error ? err.message : "Failed to submit authenticated operator decision.";
      setDecisionError(msg);
      if (err instanceof OperatorApiError && err.isConflict) {
        await pollLiveOnce(liveConfig, authSession).catch(() => {});
      }
    } finally {
      setDecisionBusy(false);
    }
  };

  const handleTogglePause = async () => {
    if (!liveConnected || sessionExpired || !authSession?.accessToken) return;
    const generation = connectionGeneration.current;
    setPauseBusy(true);
    setBannerError(null);
    try {
      const nextPaused = !(paused ?? false);
      const res = await toggleWorkloadPause({
        baseUrl: liveConfig.baseUrl,
        workloadId: liveConfig.workloadId,
        paused: nextPaused,
        bearerToken: authSession.accessToken,
      });
      if (connectionGeneration.current !== generation) return;
      setPaused(res.paused);
    } catch (err) {
      if (connectionGeneration.current !== generation) return;
      if (err instanceof OperatorApiError && err.isAuthFailure) {
        handleAuthExpiry(`Pause request rejected (HTTP 401): ${err.message}`);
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
        authSession={authSession}
        operatorRole={authSession?.role ?? null}
        liveApplyEnabled={liveApplyEnabled}
        livePolling={livePolling}
        pauseBusy={pauseBusy}
        paused={paused}
        onSelectDataset={handleSelectDataset}
        onSelectPreset={handleSelectPreset}
        onImportFile={handleImportFile}
        onOpenLiveApi={() => setLiveModalOpen(true)}
        onRefreshLive={() => void pollLiveOnce(liveConfig, authSession).catch(() => {})}
        onTogglePause={() => void handleTogglePause()}
        onLogout={() => void handleLogout()}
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
          authSession={authSession}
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
              liveHasToken={Boolean(authSession?.accessToken)}
              operatorRole={authSession?.role ?? null}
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

      <LiveApiModal
        open={liveModalOpen}
        connected={liveConnected}
        sessionExpired={sessionExpired}
        authSession={authSession}
        liveApplyEnabled={liveApplyEnabled}
        initialConfig={liveConfig}
        error={liveError}
        connecting={livePolling}
        onClose={() => {
          setLiveModalOpen(false);
          setLiveError(null);
        }}
        onStartPkceLogin={handleStartPkceLogin}
        onConnectWithToken={handleConnectWithToken}
        onLogout={handleLogout}
      />
    </div>
  );
};

export default App;
