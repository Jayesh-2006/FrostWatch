import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  Loader2,
  Lock,
  Play,
  Radio,
  RefreshCw,
  ShieldAlert,
  Square,
} from "lucide-react";
import type {
  AuthSession,
  SimulationIntensity,
  SimulationMode,
  SimulationRun,
  SimulationScenario,
  StartSimulationRequest,
  WorkloadConfig,
} from "../types/frostwatch";
import { formatUtcTime } from "../utils/formatters";
import {
  SIMULATION_INTENSITIES,
  SIMULATION_SCENARIOS,
  formatSimulationError,
  getEffectiveLimits,
  getScenarioSpec,
  isSimulationActive,
  isSimulationBlockingStart,
  isSimulationStoppable,
  simulationStatusClasses,
  simulationStatusLabel,
  validateStartSimulationInput,
} from "../utils/simulation";

interface TrafficSimulatorPanelProps {
  workload: WorkloadConfig;
  liveConnected: boolean;
  sessionExpired: boolean;
  authSession: AuthSession | null;
  paused: boolean | null;
  liveApplyEnabled: boolean | null;
  simulationFaultEnabled: boolean | null;
  faultBlockedByServer: boolean;
  simulation: SimulationRun | null;
  sessionHistory: SimulationRun[];
  apiUnavailableMessage: string | null;
  loading: boolean;
  startBusy: boolean;
  stopBusy: boolean;
  error: string | null;
  onRefresh: () => Promise<void>;
  onStart: (request: StartSimulationRequest) => Promise<void>;
  onStop: (simulationId: string) => Promise<void>;
  onOpenAuth: () => void;
}

export const TrafficSimulatorPanel: React.FC<TrafficSimulatorPanelProps> = ({
  workload,
  liveConnected,
  sessionExpired,
  authSession,
  paused,
  liveApplyEnabled,
  simulationFaultEnabled,
  faultBlockedByServer,
  simulation,
  sessionHistory,
  apiUnavailableMessage,
  loading,
  startBusy,
  stopBusy,
  error,
  onRefresh,
  onStart,
  onStop,
  onOpenAuth,
}) => {
  const [mode, setMode] = useState<SimulationMode>("live");
  const [scenario, setScenario] = useState<SimulationScenario>("normal");
  const [intensity, setIntensity] = useState<SimulationIntensity>("moderate");
  const [durationInput, setDurationInput] = useState<string>("360");
  const [requestsInput, setRequestsInput] = useState<string>("12");
  const [rpsInput, setRpsInput] = useState<string>("2");
  const [faultClearanceConfirmed, setFaultClearanceConfirmed] = useState<boolean>(false);
  const submitGuardRef = useRef<boolean>(false);

  const isOperator = authSession?.role === "operator";
  const slowLiveHardDisabled =
    liveApplyEnabled === true || simulationFaultEnabled === false || faultBlockedByServer;
  const selectedSpec = getScenarioSpec(scenario) ?? SIMULATION_SCENARIOS[0];
  const limits = useMemo(
    () => getEffectiveLimits(scenario, workload),
    [scenario, workload.max_live_requests, workload.max_live_rps]
  );

  // Clamp defaults whenever scenario changes.
  const handleSelectScenario = (nextScenario: SimulationScenario) => {
    const spec = getScenarioSpec(nextScenario);
    if (!spec) return;
    if (mode === "live" && (!spec.supportsLive || (nextScenario === "slow" && slowLiveHardDisabled))) {
      return;
    }
    if (mode === "offline" && spec.supportsOffline === false) return;
    setScenario(nextScenario);
    const nextLimits = getEffectiveLimits(nextScenario, workload);
    setRequestsInput(String(Math.min(spec.defaultRequests, nextLimits.maxRequests)));
    setRpsInput(String(Math.min(spec.defaultRps, nextLimits.maxRps)));
    if (nextScenario !== "slow") {
      setFaultClearanceConfirmed(false);
    }
  };

  const handleSelectMode = (nextMode: SimulationMode) => {
    setMode(nextMode);
    if (
      (nextMode === "live" && (!selectedSpec.supportsLive || (scenario === "slow" && slowLiveHardDisabled))) ||
      (nextMode === "offline" && selectedSpec.supportsOffline === false)
    ) {
      const fallback = SIMULATION_SCENARIOS[0];
      setScenario(fallback.id);
      const nextLimits = getEffectiveLimits(fallback.id, workload);
      setRequestsInput(String(Math.min(fallback.defaultRequests, nextLimits.maxRequests)));
      setRpsInput(String(Math.min(fallback.defaultRps, nextLimits.maxRps)));
    }
    if (nextMode === "offline") {
      setFaultClearanceConfirmed(false);
    }
  };

  // Reset owner clearance and fall back from live slow when the fault gate closes.
  useEffect(() => {
    if (slowLiveHardDisabled) {
      setFaultClearanceConfirmed(false);
      if (mode === "live" && scenario === "slow") {
        const fallback = SIMULATION_SCENARIOS[0];
        setScenario(fallback.id);
        const nextLimits = getEffectiveLimits(fallback.id, workload);
        setRequestsInput(String(Math.min(fallback.defaultRequests, nextLimits.maxRequests)));
        setRpsInput(String(Math.min(fallback.defaultRps, nextLimits.maxRps)));
      }
    }
  }, [slowLiveHardDisabled, mode, scenario, workload]);

  const parsedRequests = Number(requestsInput);
  const parsedRps = Number(rpsInput);
  const duration = durationInput.trim() === "" ? NaN : Number(durationInput);
  const profile = SIMULATION_INTENSITIES[intensity];
  const maxDuration = Math.min(360, Math.floor((workload.max_live_requests ?? 1440) / profile.rps));
  const validation = useMemo(
    () =>
      validateStartSimulationInput(
        mode === "live" ? { scenario, mode, intensity, duration_seconds: duration } : {
          scenario,
          mode,
          requests: requestsInput.trim() === "" ? NaN : parsedRequests,
          rps: rpsInput.trim() === "" ? NaN : parsedRps,
        },
        workload
      ),
    [scenario, mode, intensity, duration, requestsInput, parsedRequests, rpsInput, parsedRps, workload]
  );

  const isSlowLive = mode === "live" && scenario === "slow";
  const activeRun = isSimulationActive(simulation);
  const blockingRun = isSimulationBlockingStart(simulation);
  const stoppableRun = isSimulationStoppable(simulation);
  const livePausedBlocked = mode === "live" && paused === true;

  let startDisabledReason: string | null = null;
  if (!liveConnected || sessionExpired) {
    startDisabledReason = "Sign in with Cognito to access the shared Simulator API.";
  } else if (apiUnavailableMessage) {
    startDisabledReason = "Simulator API endpoint is unavailable on this backend.";
  } else if (!isOperator) {
    startDisabledReason =
      authSession?.role === "reader"
        ? "Read-only role ('readers' group): starting or stopping simulations requires 'operators'."
        : "No operator permissions on this Cognito account.";
  } else if (blockingRun && simulation) {
    startDisabledReason =
      simulation.status === "NEEDS_REVIEW"
        ? "Previous slow run is in NEEDS_REVIEW. Resolve and verify catalog fault restoration before starting a new run."
        : `Simulation ${simulation.simulation_id.slice(0, 8)} is ${simulationStatusLabel(simulation.status)}. Wait or stop it first.`;
  } else if (livePausedBlocked) {
    startDisabledReason =
      "Workload pause is active (409 workload_paused). Resume the workload to send live traffic, or use Offline mode.";
  } else if (isSlowLive && slowLiveHardDisabled) {
    startDisabledReason =
      liveApplyEnabled === true
        ? "Live slow dependency is blocked while live_apply_enabled=true."
        : faultBlockedByServer
          ? "Backend returned 403 fault_disabled (EnableSimulationFault is off)."
          : "Backend reports simulation fault injection is disabled.";
  } else if (isSlowLive && !faultClearanceConfirmed) {
    startDisabledReason =
      "Confirm owner clearance below before submitting a gated 350 ms live fault run.";
  } else if (!validation.valid) {
    startDisabledReason = validation.reason;
  }

  const canStart = startDisabledReason === null && !startBusy && !stopBusy;
  const canStop =
    liveConnected &&
    !sessionExpired &&
    !apiUnavailableMessage &&
    isOperator &&
    stoppableRun &&
    !stopBusy &&
    !startBusy;

  const handleStartSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canStart || !validation.valid || submitGuardRef.current) return;
    submitGuardRef.current = true;
    try {
      await onStart(validation.payload);
    } finally {
      submitGuardRef.current = false;
    }
  };

  const handleStopClick = async () => {
    if (!canStop || !simulation || submitGuardRef.current) return;
    submitGuardRef.current = true;
    try {
      await onStop(simulation.simulation_id);
    } finally {
      submitGuardRef.current = false;
    }
  };

  const durationRun = Boolean(simulation?.intensity && simulation.intensity !== "custom" && simulation.duration_seconds);
  const progressPct = simulation
    ? Math.min(100, Math.round(durationRun
      ? ((simulation.elapsed_seconds ?? 0) / simulation.duration_seconds!) * 100
      : simulation.requests > 0 ? (simulation.completed_requests / simulation.requests) * 100 : 0))
    : 0;

  const statusEntries = simulation ? Object.entries(simulation.statuses).sort() : [];
  const isRunLive = simulation?.mode === "live";
  const isRequestedByMe =
    Boolean(authSession?.subject) && simulation?.requested_by === authSession?.subject;

  return (
    <section
      aria-label="Traffic simulation controls"
      className="rounded-lg border border-slate-200 bg-white shadow-sm"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Radio className="h-4 w-4 text-teal-700" />
          <h2 className="text-sm font-semibold text-slate-900">
            Traffic Simulation Console
          </h2>
          <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
            shared / 1 active run
          </span>
          {simulation && (
            <span
              className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${simulationStatusClasses(
                simulation.status
              )}`}
            >
              {activeRun && <Loader2 className="h-3 w-3 animate-spin" />}
              {simulationStatusLabel(simulation.status)}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {liveConnected && !sessionExpired && (
            <button
              type="button"
              onClick={() => void onRefresh()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh Status
            </button>
          )}
        </div>
      </div>

      {/* Signed-out Preview */}
      {!liveConnected || sessionExpired ? (
        <div className="space-y-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-4 py-3">
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-slate-900">
                {sessionExpired
                  ? "Session expired — re-authenticate to view or control shared simulations."
                  : "Sign in with Cognito to run shared backend simulations."}
              </p>
              <p className="text-[11px] text-slate-600">
                Teammates in <span className="font-mono">readers</span> monitor live status;{" "}
                <span className="font-mono">operators</span> start or stop bounded runs against{" "}
                <span className="font-mono">{workload.workload_id}</span>. Saved offline replay
                datasets remain available on the Operator Dashboard (<span className="font-mono">/</span>).
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenAuth}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <Lock className="h-3.5 w-3.5" />
              {sessionExpired ? "Re-authenticate" : "Sign In / Live API"}
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {SIMULATION_SCENARIOS.map((item) => (
              <div
                key={item.id}
                className="rounded-md border border-slate-200 bg-slate-50/50 p-2.5 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-800">{item.label}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase ${
                      !item.supportsLive
                        ? "bg-indigo-100 text-indigo-800"
                        : item.liveGated
                          ? "bg-amber-100 text-amber-900"
                          : "bg-emerald-100 text-emerald-800"
                    }`}
                  >
                    {!item.supportsLive
                      ? "Offline only"
                      : item.liveGated
                        ? "Live gated"
                        : item.supportsOffline === false ? "Live only" : "Live + Offline"}
                  </span>
                </div>
                <p className="mt-1 text-slate-600">{item.shortDescription}</p>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 p-4 lg:grid-cols-12">
          {/* Left: Scenario Controls */}
          <form onSubmit={handleStartSubmit} className="space-y-3.5 lg:col-span-7">
            {apiUnavailableMessage && (
              <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-950">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <div>
                  <strong>Simulator endpoints unavailable:</strong> {apiUnavailableMessage} Core
                  telemetry and incident views remain active.
                </div>
              </div>
            )}

            {/* Mode Switcher + Clear Provenance Banner */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="inline-flex rounded-md border border-slate-200 bg-slate-100 p-0.5 text-xs font-medium"
                role="group"
                aria-label="Simulation execution mode"
              >
                <button
                  type="button"
                  onClick={() => handleSelectMode("live")}
                  className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 transition-colors ${
                    mode === "live"
                      ? "bg-emerald-700 font-semibold text-white shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Activity className="h-3.5 w-3.5" />
                  Live Workload
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectMode("offline")}
                  className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 transition-colors ${
                    mode === "offline"
                      ? "bg-indigo-700 font-semibold text-white shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <FlaskConical className="h-3.5 w-3.5" />
                  Offline Synthetic Fixture
                </button>
              </div>

              <span
                className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide ${
                  mode === "live"
                    ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                    : "border-indigo-300 bg-indigo-50 text-indigo-900"
                }`}
              >
                {mode === "live"
                  ? "Real HTTP -> registered demo"
                  : "Synthetic only -> no AWS telemetry"}
              </span>
            </div>

            {/* Scenario Grid */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {SIMULATION_SCENARIOS.map((item) => {
                const selected = item.id === scenario;
                const liveUnsupported = mode === "live" && !item.supportsLive;
                const offlineUnsupported = mode === "offline" && item.supportsOffline === false;
                const itemLimits = getEffectiveLimits(item.id, workload);
                const slowBlocked =
                  mode === "live" && item.id === "slow" && slowLiveHardDisabled;

                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={liveUnsupported || offlineUnsupported || slowBlocked}
                    onClick={() => handleSelectScenario(item.id)}
                    title={
                      liveUnsupported
                        ? "Offline only on this backend (400 offline_only). Switch to Offline Synthetic Fixture mode."
                        : offlineUnsupported ? "Requires live duration-based execution."
                        : slowBlocked
                          ? "Live slow dependency is disabled because the backend fault gate is closed (simulation_fault_enabled=false or live_apply_enabled=true)."
                          : item.evidenceNote
                    }
                    className={`flex flex-col justify-between rounded-md border p-2.5 text-left transition-colors ${
                      liveUnsupported || offlineUnsupported || slowBlocked
                        ? "cursor-not-allowed border-slate-200 bg-slate-100/70 opacity-60"
                        : selected
                          ? mode === "live"
                            ? "border-emerald-700 bg-emerald-50/60 ring-1 ring-emerald-700"
                            : "border-indigo-700 bg-indigo-50/60 ring-1 ring-indigo-700"
                          : "border-slate-200 bg-white hover:border-slate-400 hover:bg-slate-50"
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-1.5">
                        <span className="text-xs font-semibold text-slate-900">{item.label}</span>
                        {liveUnsupported ? (
                          <span className="shrink-0 rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase text-slate-600">
                            Offline only
                          </span>
                        ) : offlineUnsupported ? (
                          <span className="shrink-0 rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase text-slate-600">Live only</span>
                        ) : slowBlocked ? (
                          <span className="shrink-0 rounded bg-red-100 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase text-red-800">
                            Gated off
                          </span>
                        ) : mode === "live" && item.liveGated ? (
                          <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase text-amber-900">
                            Gated 350ms
                          </span>
                        ) : (
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase ${
                              mode === "live"
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-indigo-100 text-indigo-800"
                            }`}
                          >
                            {mode === "live" ? "Live" : "Offline"}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-[11px] leading-snug text-slate-600">
                        {item.shortDescription}
                      </p>
                    </div>
                    <div className="mt-2 font-mono text-[10px] text-slate-500">
                      {mode === "live" ? "30–360s · 1–4 target rps" : offlineUnsupported ? "Live duration run" : `max ${itemLimits.maxRequests} req · ${itemLimits.maxRps} rps`}
                    </div>
                  </button>
                );
              })}
            </div>

            {mode === "live" && (
              <p className="text-[11px] text-slate-500">
                Hosted requests share the worker's network source. Separate genuine shopper traffic
                is required to establish WAF collateral safety. HTTP 401 is expected for deliberately failed logins.
                {slowLiveHardDisabled && (
                  <>
                    {" "}
                    <strong>Slow Dependency</strong> is disabled in Live mode while the backend
                    fault gate is closed.
                  </>
                )}{" "}
                <button
                  type="button"
                  onClick={() => handleSelectMode("offline")}
                  className="font-medium text-indigo-700 underline hover:text-indigo-900"
                >
                  Switch to Offline Synthetic Fixture
                </button>
                .
              </p>
            )}

            {/* Gated live slow dependency notice */}
            {isSlowLive && (
              <div
                className={`rounded-md border p-3 text-xs ${
                  slowLiveHardDisabled
                    ? "border-red-200 bg-red-50 text-red-900"
                    : "border-amber-300 bg-amber-50 text-amber-950"
                }`}
              >
                <div className="flex items-start gap-2">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="space-y-2">
                    <p>
                      <strong>Gated Live Fault (fixed 350 ms catalog delay):</strong>{" "}
                      {liveApplyEnabled === true
                        ? "Disabled while live_apply_enabled=true. Backend requires live apply off for browser-managed fault runs."
                        : faultBlockedByServer
                          ? "Backend rejected live slow with 403 fault_disabled (EnableSimulationFault is false)."
                          : simulationFaultEnabled === false
                            ? "Backend reports EnableSimulationFault=false."
                            : "Requires EnableSimulationFault=true on the backend (off by default) and explicit owner clearance. If disabled, the backend returns 403 fault_disabled."}
                    </p>
                    {!slowLiveHardDisabled && isOperator && (
                      <label className="flex cursor-pointer items-center gap-2 font-medium">
                        <input
                          type="checkbox"
                          checked={faultClearanceConfirmed}
                          onChange={(e) => setFaultClearanceConfirmed(e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-amber-500 text-amber-800 focus:ring-amber-600"
                        />
                        <span>
                          Owner clearance confirmed — submit fixed 350 ms live fault run
                        </span>
                      </label>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Duration controls for live traffic and legacy controls for offline fixtures */}
            <div className="flex flex-wrap items-end gap-3 rounded-md border border-slate-200 bg-slate-50/70 p-3">
              {mode === "live" ? (
                <>
                  <div className="w-36">
                    <label htmlFor="sim-duration" className="block text-[11px] font-semibold text-slate-700">Duration (30–{maxDuration}s)</label>
                    <input id="sim-duration" type="number" min={30} max={maxDuration} step={1}
                      value={durationInput} onChange={(e) => setDurationInput(e.target.value)} disabled={!isOperator || startBusy}
                      className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500" />
                  </div>
                  <div className="min-w-40">
                    <label htmlFor="sim-intensity" className="block text-[11px] font-semibold text-slate-700">Intensity</label>
                    <select id="sim-intensity" value={intensity} onChange={(e) => setIntensity(e.target.value as SimulationIntensity)} disabled={!isOperator || startBusy}
                      className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500">
                      {Object.entries(SIMULATION_INTENSITIES).map(([id, values]) => (
                        <option key={id} value={id}>{id.charAt(0).toUpperCase() + id.slice(1)} · {values.rps} RPS</option>
                      ))}
                    </select>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {profile.concurrency} in flight maximum{validation.valid && ` · up to ${duration * profile.rps} attempts`}
                  </div>
                </>
              ) : (
              <>
              <div className="w-36">
                <label
                  htmlFor="sim-requests"
                  className="block text-[11px] font-semibold text-slate-700"
                >
                  Requests (1–{limits.maxRequests})
                </label>
                <input
                  id="sim-requests"
                  type="number"
                  min={1}
                  max={limits.maxRequests}
                  step={1}
                  inputMode="numeric"
                  value={requestsInput}
                  onChange={(e) => setRequestsInput(e.target.value)}
                  disabled={!isOperator || startBusy}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500"
                />
              </div>

              <div className="w-32">
                <label
                  htmlFor="sim-rps"
                  className="block text-[11px] font-semibold text-slate-700"
                >
                  Rate RPS (1–{limits.maxRps})
                </label>
                <input
                  id="sim-rps"
                  type="number"
                  min={1}
                  max={limits.maxRps}
                  step={1}
                  inputMode="numeric"
                  value={rpsInput}
                  onChange={(e) => setRpsInput(e.target.value)}
                  disabled={!isOperator || startBusy}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500"
                />
              </div>
              </>
              )}
              <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
                <button
                  type="submit"
                  disabled={!canStart}
                  className={`inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-xs font-semibold text-white transition-colors disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600 ${
                    mode === "live"
                      ? "bg-emerald-700 hover:bg-emerald-800"
                      : "bg-indigo-700 hover:bg-indigo-800"
                  }`}
                >
                  {startBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  {startBusy
                    ? "Starting..."
                    : mode === "live"
                      ? "Start Live Simulation"
                      : "Run Offline Fixture"}
                </button>

                {(stoppableRun || simulation?.status === "STOPPING") && (
                  <button
                    type="button"
                    disabled={!canStop}
                    onClick={() => void handleStopClick()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-red-300 bg-white px-3.5 py-2 text-xs font-semibold text-red-800 hover:bg-red-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400"
                  >
                    {stopBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Square className="h-3.5 w-3.5" />
                    )}
                    {stopBusy || simulation?.status === "STOPPING" ? "Stopping..." : "Stop Run"}
                  </button>
                )}
              </div>
            </div>

            {startDisabledReason && (
              <p className="text-[11px] text-slate-500">{startDisabledReason}</p>
            )}

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}
          </form>

          {/* Right: Shared Run Status, Results & Cleanup */}
          <div className="flex flex-col gap-3 lg:col-span-5">
            {!simulation ? (
              <div className="flex flex-1 flex-col items-center justify-center rounded-md border border-dashed border-slate-300 bg-slate-50/70 p-6 text-center text-xs text-slate-500">
                <Radio className="mb-2 h-5 w-5 text-slate-400" />
                <p className="font-medium text-slate-700">No active or recent simulation</p>
                <p className="mt-1">
                  Start a bounded run on the left, or wait for a teammate’s run to appear here
                  (shared across all signed-in sessions).
                </p>
              </div>
            ) : (
              <div
                className={`space-y-3 rounded-md border p-3.5 ${
                  simulation.status === "NEEDS_REVIEW"
                    ? "border-2 border-red-400 bg-red-50/60"
                    : simulation.status === "FAILED"
                      ? "border-red-200 bg-red-50/30"
                      : simulation.status === "COMPLETED"
                        ? "border-emerald-200 bg-emerald-50/30"
                        : "border-slate-200 bg-slate-50/50"
                }`}
              >
                {/* Run Header */}
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                          isRunLive
                            ? "border-emerald-300 bg-emerald-100 text-emerald-900"
                            : "border-indigo-300 bg-indigo-100 text-indigo-900"
                        }`}
                      >
                        {isRunLive ? "LIVE" : "OFFLINE SYNTHETIC"}
                      </span>
                      <span className="text-xs font-semibold text-slate-900">
                        {getScenarioSpec(simulation.scenario)?.label ?? simulation.scenario}
                      </span>
                    </div>
                    <p className="mt-0.5 font-mono text-[10px] text-slate-500">
                      id={simulation.simulation_id}
                    </p>
                  </div>
                  <span
                    className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${simulationStatusClasses(
                      simulation.status
                    )}`}
                  >
                    {simulationStatusLabel(simulation.status)}
                  </span>
                </div>

                {/* Progress Bar */}
                <div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-medium text-slate-700">
                      {durationRun ? "Elapsed time" : isRunLive ? "Live HTTP Requests" : "Synthetic Events Generated"}
                    </span>
                    <span className="font-mono font-semibold text-slate-900">
                      {durationRun
                        ? `${(simulation.elapsed_seconds ?? 0).toFixed(1)} / ${simulation.duration_seconds}s (${progressPct}%)`
                        : `${simulation.completed_requests} / ${simulation.requests} (${progressPct}%)`}
                    </span>
                  </div>
                  <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-200">
                    <div
                      className={`h-full rounded-full transition-all ${
                        simulation.status === "NEEDS_REVIEW" || simulation.status === "FAILED"
                          ? "bg-red-600"
                          : simulation.status === "COMPLETED"
                            ? isRunLive
                              ? "bg-emerald-600"
                              : "bg-indigo-600"
                            : simulation.status === "STOPPED"
                              ? "bg-slate-500"
                              : isRunLive
                                ? "bg-teal-600"
                                : "bg-indigo-500"
                      }`}
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>

                {isRunLive && (
                  <div className="grid grid-cols-2 gap-2 rounded border border-slate-200 bg-white p-2.5 text-[11px]">
                    <div><span className="text-slate-500">Attempted</span><p className="font-mono font-semibold text-slate-900">{simulation.attempted_requests ?? "—"} / {simulation.requests} max</p></div>
                    <div><span className="text-slate-500">Completed</span><p className="font-mono font-semibold text-slate-900">{simulation.completed_requests}</p></div>
                    <div><span className="text-slate-500">Achieved RPS</span><p className="font-mono font-semibold text-slate-900">{simulation.achieved_rps?.toFixed(2) ?? "—"} / {simulation.rps} target</p></div>
                    <div><span className="text-slate-500">Unexpected errors</span><p className="font-mono font-semibold text-slate-900">{simulation.failed_requests ?? "—"} ({simulation.error_rate == null ? "—" : `${(simulation.error_rate * 100).toFixed(2)}%`})</p></div>
                    <div><span className="text-slate-500">Intensity</span><p className="font-mono font-semibold text-slate-900">{simulation.intensity ?? "custom"}</p></div>
                    <div><span className="text-slate-500">Elapsed</span><p className="font-mono font-semibold text-slate-900">{simulation.elapsed_seconds == null ? "—" : `${simulation.elapsed_seconds.toFixed(1)}s`}</p></div>
                    {simulation.stop_reason && <div className="col-span-2 text-slate-500">Reason: <span className="font-mono text-slate-700">{simulation.stop_reason.replace(/_/g, " ")}</span></div>}
                  </div>
                )}

                {/* Outcome / Cleanup Banners */}
                {simulation.status === "NEEDS_REVIEW" && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded border border-red-300 bg-red-100 px-2.5 py-2 text-[11px] font-medium text-red-950"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
                    <span>
                      <strong>Manual review required:</strong> Catalog fault restoration could not
                      be confirmed (<code>fault_restored=false</code>). New simulations remain
                      blocked until verified.
                    </span>
                  </div>
                )}

                {simulation.status === "FAILED" && (
                  <div className="flex items-start gap-2 rounded border border-red-200 bg-red-50 px-2.5 py-2 text-[11px] text-red-900">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{formatSimulationError(simulation.error)}</span>
                  </div>
                )}

                {simulation.status === "STOPPED" && (
                  <p className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-700">
                    Run stopped. In-flight work has settled.
                  </p>
                )}

                {simulationStatusLabel(simulation.status) === "STARTING" && (
                  <p className="rounded border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11px] text-sky-900">
                    Immediate execution requested. Waiting for the worker to start.
                  </p>
                )}

                {simulation.status === "STOPPING" && (
                  <p className="rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
                    Cancellation requested. Stopping new requests; waiting for in-flight work
                    {simulation.fault_restored === false ? " and fault restoration" : ""}.
                  </p>
                )}

                {simulation.status === "COMPLETED" && (
                  <div
                    className={`flex items-start gap-2 rounded border px-2.5 py-1.5 text-[11px] ${
                      isRunLive
                        ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                        : "border-indigo-200 bg-indigo-50 text-indigo-900"
                    }`}
                  >
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      {isRunLive
                        ? "Live run completed. The dashboard will show traffic as log ingestion and settled observations become available."
                        : "Offline synthetic fixture completed. Zero traffic sent to AWS and zero live incidents created."}
                    </span>
                  </div>
                )}

                {/* HTTP Status Breakdown */}
                <div className="rounded border border-slate-200 bg-white px-2.5 py-2 text-[11px]">
                  <div className="flex items-center justify-between text-slate-500">
                    <span className="font-semibold text-slate-700">Response Status Counts</span>
                    {!isRunLive && <span className="font-mono text-[10px]">N/A (offline)</span>}
                  </div>
                  {statusEntries.length > 0 ? (
                    <div className="mt-1.5 flex flex-wrap gap-1.5 font-mono text-[11px]">
                      {statusEntries.map(([code, count]) => (
                        <span
                          key={code}
                          className={`rounded border px-2 py-0.5 font-semibold ${
                            code === "200"
                              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                              : code.startsWith("4")
                                ? "border-amber-200 bg-amber-50 text-amber-900"
                                : "border-red-200 bg-red-50 text-red-800"
                          }`}
                        >
                          {code === "None" ? "Transport failure" : `HTTP ${code}`}: {count}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-1 text-slate-500">
                      {isRunLive
                        ? activeRun
                          ? "Awaiting completed worker results..."
                          : "No HTTP status counts reported."
                        : "Offline runs return generated event counts only (no HTTP requests)."}
                    </p>
                  )}
                </div>

                {/* Metadata & Fault Cleanup State */}
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[10px] text-slate-600">
                  <div>
                    <dt className="text-slate-400">Requested by</dt>
                    <dd className="truncate text-slate-800" title={simulation.requested_by}>
                      {simulation.requested_by.slice(0, 12)}…
                      {isRequestedByMe ? " (you)" : ""}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Fault cleanup</dt>
                    <dd
                      className={
                        simulation.fault_restored === false
                          ? "font-semibold text-amber-800"
                          : simulation.fault_restored === true
                            ? "font-semibold text-emerald-700"
                            : "text-slate-700"
                      }
                    >
                      {simulation.fault_restored === null
                        ? "No fault"
                        : simulation.fault_restored
                          ? "Restored (0 ms)"
                          : activeRun
                            ? "Pending restore"
                            : "NOT restored"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Created</dt>
                    <dd className="text-slate-800">{formatUtcTime(simulation.created_at)}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-400">Updated</dt>
                    <dd className="text-slate-800">{formatUtcTime(simulation.updated_at)}</dd>
                  </div>
                </dl>
              </div>
            )}

            {/* Honest History Note + Optional Session-Only List */}
            <div className="rounded-md border border-slate-200 bg-slate-50/70 px-3 py-2 text-[11px] text-slate-600">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-700">Recent Runs</span>
                <span className="font-mono text-[10px] text-slate-500">
                  Backend stores latest run only
                </span>
              </div>
              {sessionHistory.length > 1 ? (
                <ul className="mt-1.5 divide-y divide-slate-200/70 font-mono text-[10px]">
                  {sessionHistory.slice(0, 5).map((item) => (
                    <li
                      key={item.simulation_id}
                      className="flex flex-wrap items-center justify-between gap-1.5 py-1"
                    >
                      <span className="text-slate-800">
                        {item.scenario} ({item.mode}) · {item.completed_requests}/{item.requests}
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase ${simulationStatusClasses(
                          item.status
                        )}`}
                      >
                        {simulationStatusLabel(item.status)}
                      </span>
                    </li>
                  ))}
                  <li className="pt-1 font-sans text-[10px] text-slate-500">
                    Observed in this browser tab only — server replaces the previous terminal run.
                  </li>
                </ul>
              ) : (
                <p className="mt-0.5 text-[10px] text-slate-500">
                  The Simulator API retains one current/latest record per workload (no server-side
                  history endpoint).
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
