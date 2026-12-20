import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowLeft, CheckCircle2, Lock, X } from "lucide-react";
import { IncidentDetail } from "./components/IncidentDetail";
import { IncidentList } from "./components/IncidentList";
import { LiveApiModal } from "./components/LiveApiModal";
import { TelemetryCharts } from "./components/TelemetryCharts";
import {
  TopBar,
  type FixtureDataset,
  type TelemetryPreset,
} from "./components/TopBar";
import { TrafficSimulatorPanel } from "./components/TrafficSimulatorPanel";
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
  buildCognitoLogoutUrl,
  clearPendingPkceState,
  completeCognitoCallbackIfPresent,
  normalizeAppRoute,
  refreshCognitoAccessToken,
  resolveCognitoUrls,
  revokeCognitoRefreshToken,
  type AppRoute,
} from "./services/cognitoAuth";
import {
  DEFAULT_POLL_INTERVAL_MS,
  MIN_POLL_INTERVAL_MS,
  OperatorApiError,
  SIMULATION_POLL_INTERVAL_MS,
  fetchLatestSimulation,
  fetchLiveIncidentDetail,
  fetchLiveOperatorSnapshot,
  fetchSimulationById,
  parseImportedText,
  startSimulation,
  stopSimulation,
  submitOperatorDecision,
  toggleWorkloadPause,
} from "./services/dataLoader";
import type {
  ActiveMitigationSummary,
  AuthSession,
  CurrentIncidentSummary,
  IncidentTotals,
  DataProvenance,
  LiveApiConfig,
  SimulationRun,
  StartSimulationRequest,
  TelemetryCapture,
  WatcherEvaluationEntry,
  WatcherStatus,
  WorkloadConfig,
} from "./types/frostwatch";
import { deriveTelemetryFreshness } from "./utils/formatters";
import { isSimulationActive } from "./utils/simulation";

const MAX_SESSION_SIM_HISTORY = 5;
const TOKEN_REFRESH_LEAD_MS = 45_000;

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

function upsertSimulationHistory(
  prev: SimulationRun[],
  nextRun: SimulationRun
): SimulationRun[] {
  const existingIdx = prev.findIndex((item) => item.simulation_id === nextRun.simulation_id);
  if (existingIdx >= 0) {
    const updated = [...prev];
    updated[existingIdx] = nextRun;
    return updated;
  }
  return [nextRun, ...prev].slice(0, MAX_SESSION_SIM_HISTORY);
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
    pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
    cognito: {
      loginUrl: resolved.loginUrl,
      tokenUrl: resolved.tokenUrl,
      clientId: envClientId,
      redirectUri: envRedirectUri,
    },
  };
}

export const App: React.FC = () => {
  const [activeRoute, setActiveRoute] = useState<AppRoute>(() =>
    normalizeAppRoute(window.location.pathname)
  );
  const [dataset, setDataset] = useState<FixtureDataset>("sandbox_eval");
  const [provenance, setProvenance] = useState<DataProvenance>("saved_fixture");
  const [telemetryPreset, setTelemetryPreset] = useState<TelemetryPreset>("foundation");
  const [workload, setWorkload] = useState<WorkloadConfig>(SAVED_WORKLOAD);
  const [telemetry, setTelemetry] = useState<TelemetryCapture | null>(
    CAPTURED_FOUNDATION_TELEMETRY
  );
  const [watcher, setWatcher] = useState<WatcherStatus | null>(null);
  const [incidentTotals, setIncidentTotals] = useState<IncidentTotals | null>(null);
  const [currentIncident, setCurrentIncident] = useState<CurrentIncidentSummary | null>(null);
  const [activeMitigation, setActiveMitigation] = useState<ActiveMitigationSummary | null>(null);
  const [freshnessNowMs, setFreshnessNowMs] = useState<number>(() => Date.now());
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

  // Authenticated Live Cognito + Operator API state (strictly in memory)
  const [liveModalOpen, setLiveModalOpen] = useState(false);
  const [liveConfig, setLiveConfig] = useState<LiveApiConfig>(readInitialLiveConfig);
  const [authSession, setAuthSession] = useState<AuthSession | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [refreshingSession, setRefreshingSession] = useState(false);
  const [liveConnected, setLiveConnected] = useState(false);
  const [livePolling, setLivePolling] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [paused, setPaused] = useState<boolean | null>(null);
  const [liveApplyEnabled, setLiveApplyEnabled] = useState<boolean | null>(null);
  const [simulationFaultEnabled, setSimulationFaultEnabled] = useState<boolean | null>(null);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [decisionPendingAction, setDecisionPendingAction] = useState<"approve" | "reject" | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [decisionNotice, setDecisionNotice] = useState<string | null>(null);

  // Shared traffic simulator state
  const [simulation, setSimulation] = useState<SimulationRun | null>(null);
  const [simulationHistory, setSimulationHistory] = useState<SimulationRun[]>([]);
  const [simulationLoading, setSimulationLoading] = useState(false);
  const [simulationStartBusy, setSimulationStartBusy] = useState(false);
  const [simulationStopBusy, setSimulationStopBusy] = useState(false);
  const [simulationError, setSimulationError] = useState<string | null>(null);
  const [simulationPollError, setSimulationPollError] = useState<string | null>(null);
  const [simulationApiUnavailable, setSimulationApiUnavailable] = useState<string | null>(null);
  const [simulationFaultBlocked, setSimulationFaultBlocked] = useState(false);

  const callbackExchange = useRef<ReturnType<typeof completeCognitoCallbackIfPresent> | null>(null);
  const connectionGeneration = useRef(0);
  const pollInFlight = useRef<number | null>(null);
  const liveSnapshotGeneration = useRef<number | null>(null);
  const pollAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const simPollInFlight = useRef<number | null>(null);
  const simPollAbortRef = useRef<AbortController | null>(null);
  const simPollBackoffUntilMs = useRef(0);
  const simMutationInFlight = useRef(false);
  const decisionInFlight = useRef(false);
  const pollBackoffUntilMs = useRef(0);
  const refreshInFlight = useRef<Promise<AuthSession | null> | null>(null);
  const activeRouteRef = useRef<AppRoute>(activeRoute);

  const abortInFlightRequests = useCallback(() => {
    pollAbortRef.current?.abort();
    pollAbortRef.current = null;
    detailAbortRef.current?.abort();
    detailAbortRef.current = null;
    simPollAbortRef.current?.abort();
    simPollAbortRef.current = null;
  }, []);

  useEffect(() => {
    activeRouteRef.current = activeRoute;
  }, [activeRoute]);

  const navigate = useCallback((route: AppRoute) => {
    const normalized = normalizeAppRoute(route);
    if (window.location.pathname !== normalized) {
      window.history.pushState({}, "", normalized);
    }
    setActiveRoute(normalized);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setActiveRoute(normalizeAppRoute(window.location.pathname));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const clearSimulationState = useCallback(() => {
    setSimulation(null);
    setSimulationHistory([]);
    setSimulationLoading(false);
    setSimulationStartBusy(false);
    setSimulationStopBusy(false);
    setSimulationError(null);
    setSimulationPollError(null);
    simPollBackoffUntilMs.current = 0;
    setSimulationApiUnavailable(null);
    setSimulationFaultBlocked(false);
  }, []);

  const restoreFixturesView = useCallback(
    (noticeMessage: string | null = null) => {
      connectionGeneration.current += 1;
      abortInFlightRequests();
      pollInFlight.current = null;
      simPollInFlight.current = null;
      pollBackoffUntilMs.current = 0;
      decisionInFlight.current = false;
      refreshInFlight.current = null;
      setRefreshingSession(false);
      setLivePolling(false);
      setLiveConnected(false);
      setSessionExpired(false);
      setAuthSession(null);
      setPaused(null);
      setLiveApplyEnabled(null);
      setSimulationFaultEnabled(null);
      setWatcher(null);
      setCurrentIncident(null);
      setIncidentTotals(null);
      setActiveMitigation(null);
      setDecisionBusy(false);
      setDecisionPendingAction(null);
      clearSimulationState();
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
      setDecisionNotice(null);
      setLiveError(null);
      setBannerNotice(noticeMessage);
    },
    [abortInFlightRequests, clearSimulationState]
  );

  const handleAuthExpiry = useCallback((reason: string) => {
    connectionGeneration.current += 1;
    abortInFlightRequests();
    pollInFlight.current = null;
    simPollInFlight.current = null;
    pollBackoffUntilMs.current = 0;
    decisionInFlight.current = false;
    refreshInFlight.current = null;
    setRefreshingSession(false);
    setLivePolling(false);
    setSimulationLoading(false);
    setDecisionBusy(false);
    setDecisionPendingAction(null);
    setSessionExpired(true);
    setAuthSession((prev) =>
      prev ? { ...prev, accessToken: "", refreshToken: null } : null
    );
    setBannerError(reason);
    setLiveError(reason);
  }, [abortInFlightRequests]);

  const applySimulationUpdate = useCallback((nextRun: SimulationRun | null) => {
    setSimulation(nextRun);
    if (nextRun) {
      setSimulationHistory((prev) => upsertSimulationHistory(prev, nextRun));
    }
  }, []);

  const ensureFreshSession = useCallback(
    async (
      cfg: LiveApiConfig,
      session: AuthSession | null,
      forceRefresh = false
    ): Promise<AuthSession | null> => {
      if (!session?.accessToken) {
        handleAuthExpiry("No active Cognito access token. Sign in again to continue.");
        return null;
      }
      const needsRefresh =
        forceRefresh ||
        (session.expiresAtMs !== null &&
          Date.now() >= session.expiresAtMs - TOKEN_REFRESH_LEAD_MS);

      if (!needsRefresh) {
        return session;
      }

      const clientId = session.clientId || cfg.cognito.clientId;
      if (session.refreshToken && cfg.cognito.tokenUrl && clientId) {
        const generation = connectionGeneration.current;
        if (!refreshInFlight.current) {
          setRefreshingSession(true);
          refreshInFlight.current = refreshCognitoAccessToken({
            tokenUrl: cfg.cognito.tokenUrl,
            clientId,
            refreshToken: session.refreshToken,
          })
            .then((refreshed) => {
              if (connectionGeneration.current !== generation) {
                return null;
              }
              setAuthSession(refreshed);
              setSessionExpired(false);
              setLiveError(null);
              return refreshed;
            })
            .catch((err) => {
              if (connectionGeneration.current !== generation) {
                return null;
              }
              const msg =
                err instanceof Error ? err.message : "Failed to refresh Cognito access token.";
              if (forceRefresh || (session.expiresAtMs !== null && Date.now() >= session.expiresAtMs)) {
                handleAuthExpiry(`Cognito session refresh failed: ${msg}. Sign in again.`);
                return null;
              }
              return session;
            })
            .finally(() => {
              if (connectionGeneration.current === generation) {
                setRefreshingSession(false);
                refreshInFlight.current = null;
              }
            });
        }
        return refreshInFlight.current;
      }

      if (session.expiresAtMs !== null && Date.now() >= session.expiresAtMs) {
        handleAuthExpiry("Cognito access token expired. Re-authenticate to resume live monitoring.");
        return null;
      }
      return session;
    },
    [handleAuthExpiry]
  );

  const pollSimulationOnce = useCallback(
    async (
      cfg: LiveApiConfig,
      session: AuthSession | null,
      options?: { simulationId?: string }
    ): Promise<SimulationRun | null> => {
      const generation = connectionGeneration.current;
      if (simPollInFlight.current === generation || simMutationInFlight.current || Date.now() < simPollBackoffUntilMs.current) return null;
      simPollInFlight.current = generation;
      const controller = new AbortController();
      simPollAbortRef.current = controller;
      setSimulationLoading(true);
      try {
        const activeSession = await ensureFreshSession(cfg, session);
        if (!activeSession || connectionGeneration.current !== generation || controller.signal.aborted) {
          return null;
        }
        let nextRun: SimulationRun | null;
        if (options?.simulationId) {
          try {
            nextRun = await fetchSimulationById({
              baseUrl: cfg.baseUrl,
              workloadId: cfg.workloadId,
              simulationId: options.simulationId,
              bearerToken: activeSession.accessToken,
              signal: controller.signal,
            });
          } catch (err) {
            // A teammate may have replaced the terminal run with a newer simulation ID.
            if (err instanceof OperatorApiError && err.status === 404) {
              nextRun = await fetchLatestSimulation({
                baseUrl: cfg.baseUrl,
                workloadId: cfg.workloadId,
                bearerToken: activeSession.accessToken,
                signal: controller.signal,
              });
            } else {
              throw err;
            }
          }
        } else {
          nextRun = await fetchLatestSimulation({
            baseUrl: cfg.baseUrl,
            workloadId: cfg.workloadId,
            bearerToken: activeSession.accessToken,
            signal: controller.signal,
          });
        }
        if (connectionGeneration.current !== generation || controller.signal.aborted) return null;
        setSimulationApiUnavailable(null);
        setSimulationPollError(null);
        simPollBackoffUntilMs.current = 0;
        applySimulationUpdate(nextRun);
        return nextRun;
      } catch (err) {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
          return null;
        }
        if (connectionGeneration.current !== generation) return null;
        if (err instanceof OperatorApiError && err.isAuthFailure) {
          handleAuthExpiry(
            `Session rejected while reading simulation status (HTTP 401): ${err.message}`
          );
          return null;
        }
        if (err instanceof OperatorApiError && (err.status === 404 || err.status === 405)) {
          setSimulationApiUnavailable(
            `Backend returned HTTP ${err.status} for simulator route (endpoints may not be deployed yet).`
          );
          return null;
        }
        if (err instanceof OperatorApiError && err.isThrottled) {
          simPollBackoffUntilMs.current = Date.now() + Math.max(2, err.retryAfterSeconds ?? 4) * 1000;
        }
        const msg =
          err instanceof Error ? err.message : "Failed to read shared simulation status.";
        setSimulationPollError(msg);
        return null;
      } finally {
        if (simPollAbortRef.current === controller) simPollAbortRef.current = null;
        if (simPollInFlight.current === generation) simPollInFlight.current = null;
        if (connectionGeneration.current === generation) setSimulationLoading(false);
      }
    },
    [applySimulationUpdate, ensureFreshSession, handleAuthExpiry]
  );

  const pollLiveOnce = useCallback(
    async (
      cfg: LiveApiConfig,
      session: AuthSession | null,
      options?: { bypassBackoff?: boolean }
    ) => {
      const generation = connectionGeneration.current;
      // Reserve the in-flight slot before async token refresh so overlapping polls cannot stack.
      if (pollInFlight.current === generation) return;
      if (!options?.bypassBackoff && Date.now() < pollBackoffUntilMs.current) return;
      pollInFlight.current = generation;
      const controller = new AbortController();
      pollAbortRef.current = controller;
      setLivePolling(true);
      try {
        const activeSession = await ensureFreshSession(cfg, session);
        if (!activeSession || connectionGeneration.current !== generation || controller.signal.aborted) {
          return;
        }
        const snap = await fetchLiveOperatorSnapshot({
          baseUrl: cfg.baseUrl,
          workloadId: cfg.workloadId,
          bearerToken: activeSession.accessToken,
          signal: controller.signal,
          onTelemetry: (capture) => {
            // After the initial authenticated snapshot, render metrics as soon
            // as they arrive, even when the incident history request is slower.
            if (controller.signal.aborted || connectionGeneration.current !== generation
                || liveSnapshotGeneration.current !== generation) return;
            setTelemetry(capture);
            setFreshnessNowMs(Date.now());
          },
        });
        if (connectionGeneration.current !== generation || controller.signal.aborted) return;
        liveSnapshotGeneration.current = generation;
        pollBackoffUntilMs.current = 0;
        setLiveError(null);
        setLiveConnected(true);
        setSessionExpired(false);
        setProvenance("live_api");
        setPaused(snap.paused);
        setLiveApplyEnabled(snap.liveApplyEnabled);
        setSimulationFaultEnabled(snap.simulationFaultEnabled);
        setWatcher(snap.watcher);
        setCurrentIncident(snap.currentIncident);
        setIncidentTotals(snap.incidentTotals);
        setActiveMitigation(snap.activeMitigation);
        if (snap.workload) setWorkload(snap.workload);
        // Preserve chart continuity across refreshes; never inject mock data on live snapshots.
        setTelemetry(snap.telemetry);
        setEvaluations(snap.evaluations);
        setSelectedKey((prev) =>
          snap.evaluations.some((e) => e.record_key === prev)
            ? prev
            : pickDefaultSelection(snap.evaluations)
        );
        setLastUpdatedAt(snap.fetchedAt);
        setFreshnessNowMs(Date.now());
        setSourceLabel(`Live Operator API (${cfg.baseUrl})`);
        setBannerError(null);
        setBannerNotice(null);
      } catch (err) {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
          return;
        }
        if (connectionGeneration.current !== generation) return;
        if (err instanceof OperatorApiError && err.isAuthFailure) {
          handleAuthExpiry(
            `Authentication failed (HTTP 401): ${err.message}. Live polling stopped.`
          );
          throw err;
        }
        if (err instanceof OperatorApiError && err.isThrottled) {
          const waitSec = err.retryAfterSeconds ?? 6;
          pollBackoffUntilMs.current = Date.now() + waitSec * 1000;
        }
        const msg = err instanceof Error ? err.message : "Failed to connect to Operator API.";
        setLiveError(msg);
        if (err instanceof OperatorApiError && err.isPermissionDenied) {
          setLiveConnected(false);
          setBannerError(`Access denied (HTTP 403): ${msg}`);
        }
        throw err;
      } finally {
        if (pollAbortRef.current === controller) pollAbortRef.current = null;
        if (pollInFlight.current === generation) pollInFlight.current = null;
        if (connectionGeneration.current === generation) setLivePolling(false);
      }
    },
    [ensureFreshSession, handleAuthExpiry]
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
        const targetRoute = normalizeAppRoute(outcome.returnPath);
        if (window.location.pathname !== targetRoute) {
          window.history.replaceState({}, document.title, targetRoute);
        }
        activeRouteRef.current = targetRoute;
        setActiveRoute(targetRoute);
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
    setDecisionNotice(null);
    try {
      const text = await file.text();
      const parsed = parseImportedText(text, file.name);
      connectionGeneration.current += 1;
      abortInFlightRequests();
      pollInFlight.current = null;
      simPollInFlight.current = null;
      setLivePolling(false);
      setLiveConnected(false);
      setSessionExpired(false);
      setAuthSession(null);
      setPaused(null);
      setLiveApplyEnabled(null);
      setSimulationFaultEnabled(null);
      setWatcher(null);
      setCurrentIncident(null);
      setIncidentTotals(null);
      setActiveMitigation(null);
      clearSimulationState();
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
      returnPath: activeRouteRef.current,
    });
  };

  const handleConnectWithToken = async (cfg: LiveApiConfig, session: AuthSession) => {
    const normalized: LiveApiConfig = {
      ...cfg,
      pollIntervalMs: Math.max(MIN_POLL_INTERVAL_MS, cfg.pollIntervalMs),
    };
    connectionGeneration.current += 1;
    clearSimulationState();
    setLiveConfig(normalized);
    setAuthSession(session);
    setSessionExpired(false);
    await pollLiveOnce(normalized, session);
    setLiveModalOpen(false);
  };

  const handleManualRefreshSession = async () => {
    if (!authSession?.refreshToken) return;
    setLiveError(null);
    await ensureFreshSession(liveConfig, authSession, true);
  };

  const handleLogout = async (hostedLogout = false) => {
    const previousSession = authSession;
    const previousCognito = liveConfig.cognito;
    clearPendingPkceState();
    setLiveModalOpen(false);
    restoreFixturesView("Signed out. In-memory Cognito session cleared.");
    await revokeCognitoRefreshToken({
      tokenUrl: previousCognito.tokenUrl,
      clientId: previousSession?.clientId || previousCognito.clientId,
      refreshToken: previousSession?.refreshToken,
    });
    if (hostedLogout) {
      const clientId = previousSession?.clientId || previousCognito.clientId;
      const logoutUri = previousCognito.redirectUri || `${window.location.origin}/`;
      if (previousCognito.loginUrl && clientId && logoutUri) {
        try {
          const logoutUrl = buildCognitoLogoutUrl({
            loginUrl: previousCognito.loginUrl,
            tokenUrl: previousCognito.tokenUrl,
            clientId,
            logoutUri,
          });
          window.location.assign(logoutUrl);
        } catch (err) {
          setBannerError(
            err instanceof Error ? err.message : "Failed to redirect to Cognito Hosted UI logout."
          );
        }
      }
    }
  };

  // Monitor access token expiry in memory; refresh silently via refresh_token when available.
  useEffect(() => {
    if (!authSession?.expiresAtMs || !authSession.accessToken) return;
    const canRefresh = Boolean(
      authSession.refreshToken &&
        liveConfig.cognito.tokenUrl &&
        (authSession.clientId || liveConfig.cognito.clientId)
    );
    const delayMs = canRefresh
      ? authSession.expiresAtMs - Date.now() - TOKEN_REFRESH_LEAD_MS
      : authSession.expiresAtMs - Date.now() + 250;

    if (delayMs <= 0) {
      if (canRefresh) {
        void ensureFreshSession(liveConfig, authSession, true);
      } else {
        handleAuthExpiry("Cognito access token expired. Sign in again to resume live monitoring.");
      }
      return;
    }

    const timer = window.setTimeout(() => {
      if (canRefresh) {
        void ensureFreshSession(liveConfig, authSession, true);
      } else {
        handleAuthExpiry("Cognito access token expired. Sign in again to resume live monitoring.");
      }
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [authSession, liveConfig, ensureFreshSession, handleAuthExpiry]);

  // Poll telemetry every 3s (configurable, min 3s) while signed in, unexpired, and visible.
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
          err instanceof OperatorApiError && err.isThrottled
            ? `Rate limited by Operator API (HTTP 429). Retaining last valid telemetry and backing off briefly.`
            : err instanceof Error
              ? `Live polling error from ${liveConfig.baseUrl}: ${err.message} (retaining last valid telemetry)`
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

  // Keep telemetry freshness age counter current in live mode.
  useEffect(() => {
    if (!liveConnected || sessionExpired) return;
    const id = window.setInterval(() => setFreshnessNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [liveConnected, sessionExpired]);

  // Abort any outstanding authenticated requests on unmount.
  useEffect(() => () => abortInFlightRequests(), [abortInFlightRequests]);

  // Poll the specific active run every 2s, or the latest run when idle, on /simulator.
  const activeSimulationId = isSimulationActive(simulation) ? simulation?.simulation_id ?? null : null;
  useEffect(() => {
    if (
      activeRoute !== "/simulator" ||
      !liveConnected ||
      sessionExpired ||
      !liveConfig.baseUrl ||
      !authSession?.accessToken
    ) {
      return;
    }

    const tick = () => {
      if (document.hidden) return;
      void pollSimulationOnce(liveConfig, authSession, activeSimulationId ? { simulationId: activeSimulationId } : undefined);
    };

    tick();
    const id = window.setInterval(tick, SIMULATION_POLL_INTERVAL_MS);
    const onVisibility = () => {
      if (!document.hidden) {
        tick();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [
    activeRoute,
    liveConnected,
    sessionExpired,
    liveConfig,
    authSession,
    activeSimulationId,
    pollSimulationOnce,
  ]);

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
    const controller = new AbortController();
    detailAbortRef.current?.abort();
    detailAbortRef.current = controller;
    void fetchLiveIncidentDetail({
      baseUrl: liveConfig.baseUrl,
      incidentId,
      bearerToken: authSession.accessToken,
      signal: controller.signal,
    })
      .then((fresh) => {
        if (controller.signal.aborted) return;
        setEvaluations((prev) =>
          prev.map((row) =>
            row.record_key === selectedEntry.record_key ? { ...row, incident: fresh } : row
          )
        );
      })
      .catch((err) => {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
          return;
        }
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
      controller.abort();
      if (detailAbortRef.current === controller) {
        detailAbortRef.current = null;
      }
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

  const handleStartSimulation = async (request: StartSimulationRequest) => {
    if (!liveConnected || sessionExpired || simMutationInFlight.current) return;
    const generation = connectionGeneration.current;
    simMutationInFlight.current = true;
    simPollAbortRef.current?.abort();
    setSimulationStartBusy(true);
    setSimulationError(null);
    try {
      const activeSession = await ensureFreshSession(liveConfig, authSession);
      if (!activeSession || connectionGeneration.current !== generation) return;
      const created = await startSimulation({
        baseUrl: liveConfig.baseUrl,
        workloadId: liveConfig.workloadId,
        request,
        bearerToken: activeSession.accessToken,
      });
      if (connectionGeneration.current !== generation) return;
      setSimulationApiUnavailable(null);
      applySimulationUpdate(created);
    } catch (err) {
      if (connectionGeneration.current !== generation) return;
      if (err instanceof OperatorApiError && err.isAuthFailure) {
        handleAuthExpiry(`Simulation start rejected (HTTP 401): ${err.message}`);
        return;
      }
      if (err instanceof OperatorApiError && err.code === "fault_disabled") {
        setSimulationFaultBlocked(true);
      }
      if (err instanceof OperatorApiError && (err.status === 404 || err.status === 405)) {
        setSimulationApiUnavailable(
          `Backend returned HTTP ${err.status} for simulator route (endpoints may not be deployed yet).`
        );
      }
      const msg =
        err instanceof Error ? err.message : "Failed to start simulation.";
      setSimulationError(msg);
      if (err instanceof OperatorApiError && err.isConflict) {
        await pollSimulationOnce(liveConfig, authSession);
        if (err.code === "workload_paused") {
          await pollLiveOnce(liveConfig, authSession).catch(() => {});
        }
      }
    } finally {
      simMutationInFlight.current = false;
      if (connectionGeneration.current === generation) {
        setSimulationStartBusy(false);
      }
    }
  };

  const handleStopSimulation = async (simulationId: string) => {
    if (!liveConnected || sessionExpired || simMutationInFlight.current) return;
    const generation = connectionGeneration.current;
    simMutationInFlight.current = true;
    simPollAbortRef.current?.abort();
    setSimulationStopBusy(true);
    setSimulationError(null);
    try {
      const activeSession = await ensureFreshSession(liveConfig, authSession);
      if (!activeSession || connectionGeneration.current !== generation) return;
      const updated = await stopSimulation({
        baseUrl: liveConfig.baseUrl,
        workloadId: liveConfig.workloadId,
        simulationId,
        bearerToken: activeSession.accessToken,
      });
      if (connectionGeneration.current !== generation) return;
      applySimulationUpdate(updated);
    } catch (err) {
      if (connectionGeneration.current !== generation) return;
      if (err instanceof OperatorApiError && err.isAuthFailure) {
        handleAuthExpiry(`Simulation stop rejected (HTTP 401): ${err.message}`);
        return;
      }
      setSimulationError(err instanceof Error ? err.message : "Failed to stop simulation.");
      if (err instanceof OperatorApiError && (err.status === 404 || err.isConflict)) {
        await pollSimulationOnce(liveConfig, authSession);
      }
    } finally {
      simMutationInFlight.current = false;
      if (connectionGeneration.current === generation) {
        setSimulationStopBusy(false);
      }
    }
  };

  const handleOperatorDecision = async (
    incidentId: string,
    proposalDigest: string,
    decision: "approve" | "reject"
  ) => {
    if (!liveConnected || sessionExpired || decisionInFlight.current) return;
    const generation = connectionGeneration.current;
    decisionInFlight.current = true;
    setDecisionBusy(true);
    setDecisionPendingAction(decision);
    setDecisionError(null);
    setDecisionNotice(null);
    try {
      const activeSession = await ensureFreshSession(liveConfig, authSession);
      if (!activeSession || connectionGeneration.current !== generation) return;
      const updated = await submitOperatorDecision({
        baseUrl: liveConfig.baseUrl,
        incidentId,
        proposalDigest,
        decision,
        bearerToken: activeSession.accessToken,
      });
      if (connectionGeneration.current !== generation) return;
      if (updated) {
        setEvaluations((prev) =>
          prev.map((row) =>
            row.incident?.incident_id === incidentId ? { ...row, incident: updated } : row
          )
        );
      }
      setDecisionNotice(
        decision === "approve"
          ? "Approval recorded for the exact proposal digest. Awaiting asynchronous verification."
          : "Rejection recorded. Zero mitigation writes were performed."
      );
      await pollLiveOnce(liveConfig, activeSession, { bypassBackoff: true });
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
        await pollLiveOnce(liveConfig, authSession, { bypassBackoff: true }).catch(() => {});
      }
    } finally {
      decisionInFlight.current = false;
      if (connectionGeneration.current === generation) {
        setDecisionBusy(false);
        setDecisionPendingAction(null);
      }
    }
  };

  const handleTogglePause = async () => {
    if (!liveConnected || sessionExpired || pauseBusy) return;
    const generation = connectionGeneration.current;
    setPauseBusy(true);
    setBannerError(null);
    try {
      const activeSession = await ensureFreshSession(liveConfig, authSession);
      if (!activeSession || connectionGeneration.current !== generation) return;
      const nextPaused = !(paused ?? false);
      const res = await toggleWorkloadPause({
        baseUrl: liveConfig.baseUrl,
        workloadId: liveConfig.workloadId,
        paused: nextPaused,
        bearerToken: activeSession.accessToken,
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
      if (connectionGeneration.current === generation) setPauseBusy(false);
    }
  };

  const effectiveFreshness = deriveTelemetryFreshness(telemetry, freshnessNowMs);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <TopBar
        activeRoute={activeRoute}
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
        pollIntervalMs={Math.max(MIN_POLL_INTERVAL_MS, liveConfig.pollIntervalMs)}
        freshness={liveConnected ? effectiveFreshness : null}
        pauseBusy={pauseBusy}
        paused={paused}
        onSelectDataset={handleSelectDataset}
        onSelectPreset={handleSelectPreset}
        onImportFile={handleImportFile}
        onOpenLiveApi={() => setLiveModalOpen(true)}
        onRefreshLive={() =>
          void pollLiveOnce(liveConfig, authSession, { bypassBackoff: true }).catch(() => {})
        }
        onTogglePause={() => void handleTogglePause()}
        onLogout={() => void handleLogout(false)}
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
        {activeRoute === "/simulator" ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs shadow-sm">
              <div className="space-y-0.5">
                <p className="font-semibold text-slate-900">
                  Dedicated Traffic Simulator (<span className="font-mono">/simulator</span>)
                </p>
                <p className="text-[11px] text-slate-600">
                  Shares the registered workload, Cognito session, and pause state with the
                  Operator Dashboard. Use the direct simulator URL to open this demonstration tool.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <span className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-slate-700">
                  <Lock className="h-3 w-3" />
                  live_apply={liveApplyEnabled === null ? "—" : String(liveApplyEnabled)}
                </span>
                <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-slate-700">
                  sim_fault={simulationFaultEnabled === null ? "—" : String(simulationFaultEnabled)}
                </span>
                <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-slate-700">
                  paused={paused === null ? "—" : String(paused)}
                </span>
                <button
                  type="button"
                  onClick={() => navigate("/")}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 font-sans text-xs font-medium text-slate-800 hover:bg-slate-50"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Operator Dashboard
                </button>
              </div>
            </div>

            <TrafficSimulatorPanel
              workload={workload}
              liveConnected={liveConnected}
              sessionExpired={sessionExpired}
              authSession={authSession}
              paused={paused}
              liveApplyEnabled={liveApplyEnabled}
              simulationFaultEnabled={simulationFaultEnabled}
              faultBlockedByServer={simulationFaultBlocked}
              simulation={simulation}
              sessionHistory={simulationHistory}
              apiUnavailableMessage={simulationApiUnavailable}
              loading={simulationLoading}
              startBusy={simulationStartBusy}
              stopBusy={simulationStopBusy}
              error={simulationError ?? simulationPollError}
              onRefresh={async () => {
                await pollSimulationOnce(liveConfig, authSession);
              }}
              onStart={handleStartSimulation}
              onStop={handleStopSimulation}
              onOpenAuth={() => setLiveModalOpen(true)}
            />
          </>
        ) : (
          <>
            <WorkloadOverview
              workload={workload}
              telemetry={telemetry}
              watcher={watcher}
              freshness={effectiveFreshness}
              currentIncident={currentIncident}
              incidentTotals={incidentTotals}
              activeMitigation={activeMitigation}
              evaluations={evaluations}
              provenance={provenance}
              authSession={authSession}
              liveApplyEnabled={liveApplyEnabled}
              paused={paused}
              sessionExpired={sessionExpired}
              pollIntervalMs={Math.max(MIN_POLL_INTERVAL_MS, liveConfig.pollIntervalMs)}
              lastError={liveError}
              onSelectIncident={(incidentId) => {
                const match = evaluations.find((e) => e.incident?.incident_id === incidentId);
                if (match) {
                  setSelectedKey(match.record_key);
                  setDecisionError(null);
                  setDecisionNotice(null);
                  document
                    .getElementById("incident-detail-panel")
                    ?.scrollIntoView({ behavior: "smooth", block: "start" });
                }
              }}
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
                    setDecisionNotice(null);
                  }}
                />
              </div>
              <div id="incident-detail-panel" className="lg:col-span-8">
                <IncidentDetail
                  entry={selectedEntry}
                  provenance={provenance}
                  liveHasToken={Boolean(authSession?.accessToken)}
                  operatorRole={authSession?.role ?? null}
                  liveApplyEnabled={liveApplyEnabled}
                  workloadPaused={paused}
                  sessionExpired={sessionExpired}
                  decisionBusy={decisionBusy}
                  decisionPendingAction={decisionPendingAction}
                  decisionError={decisionError}
                  decisionNotice={decisionNotice}
                  onOperatorDecision={handleOperatorDecision}
                />
              </div>
            </section>
          </>
        )}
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
        refreshingSession={refreshingSession}
        onClose={() => {
          setLiveModalOpen(false);
          setLiveError(null);
        }}
        onStartPkceLogin={handleStartPkceLogin}
        onConnectWithToken={handleConnectWithToken}
        onRefreshSession={handleManualRefreshSession}
        onLogout={handleLogout}
      />
    </div>
  );
};

export default App;
