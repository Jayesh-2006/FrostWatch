import type {
  SimulationMode,
  SimulationRun,
  SimulationScenario,
  SimulationStatus,
  StartSimulationRequest,
  WorkloadConfig,
} from "../types/frostwatch.ts";

export interface SimulationScenarioSpec {
  id: SimulationScenario;
  label: string;
  shortDescription: string;
  supportsLive: boolean;
  liveGated?: boolean;
  maxRequests: number;
  maxRps: number;
  defaultRequests: number;
  defaultRps: number;
  evidenceNote: string;
}

export const SIMULATION_SCENARIOS: readonly SimulationScenarioSpec[] = [
  {
    id: "normal",
    label: "Normal Traffic",
    shortDescription:
      "Steady healthy catalog and health reads used to establish or verify baseline behavior.",
    supportsLive: true,
    maxRequests: 60,
    maxRps: 2,
    defaultRequests: 12,
    defaultRps: 2,
    evidenceNote: "Live HTTP smoke or offline synthetic fixture.",
  },
  {
    id: "flash",
    label: "Genuine Traffic Surge",
    shortDescription:
      "Higher-rate browsing surge simulating legitimate shoppers (flash-sale control).",
    supportsLive: true,
    maxRequests: 100,
    maxRps: 4,
    defaultRequests: 24,
    defaultRps: 4,
    evidenceNote: "Live HTTP smoke or offline synthetic fixture.",
  },
  {
    id: "slow",
    label: "Slow Dependency",
    shortDescription:
      "Catalog read traffic with a fixed 350 ms backend fault delay (gated in live mode).",
    supportsLive: true,
    liveGated: true,
    maxRequests: 40,
    maxRps: 2,
    defaultRequests: 12,
    defaultRps: 2,
    evidenceNote:
      "Live requires EnableSimulationFault=true and live_apply_enabled=false; offline generates a fixture without touching AWS config.",
  },
  {
    id: "flood",
    label: "Bot Flood",
    shortDescription:
      "Repeated login-abuse bursts simulating credential stuffing / bot flood traffic.",
    supportsLive: true,
    maxRequests: 100,
    maxRps: 4,
    defaultRequests: 48,
    defaultRps: 4,
    evidenceNote:
      "Live failed demo logins or offline fixture. HTTP 401 is expected; edge blocks require WAF evidence.",
  },
  {
    id: "scrape",
    label: "Catalog Scraping",
    shortDescription:
      "High-frequency catalog crawl patterns simulating automated price/inventory scraping.",
    supportsLive: true,
    maxRequests: 100,
    maxRps: 4,
    defaultRequests: 48,
    defaultRps: 4,
    evidenceNote:
      "Live repeated catalog reads or offline fixture. All hosted traffic uses the worker's network source.",
  },
  {
    id: "mixed",
    label: "Mixed Incident",
    shortDescription:
      "Combined abusive bursts and genuine shopping activity for collateral evaluation.",
    supportsLive: true,
    maxRequests: 100,
    maxRps: 4,
    defaultRequests: 60,
    defaultRps: 4,
    evidenceNote:
      "Live failed logins and concentrated catalog reads mixed with browsing. Separate genuine traffic is required for WAF safety evidence.",
  },
];

const SCENARIO_MAP = new Map<string, SimulationScenarioSpec>(
  SIMULATION_SCENARIOS.map((spec) => [spec.id, spec])
);

export const ACTIVE_SIMULATION_STATUSES = new Set<string>([
  "QUEUED",
  "RUNNING",
  "STOPPING",
]);

export const BLOCKING_SIMULATION_STATUSES = new Set<string>([
  "QUEUED",
  "RUNNING",
  "STOPPING",
  "NEEDS_REVIEW",
]);

export const STOPPABLE_SIMULATION_STATUSES = new Set<string>([
  "QUEUED",
  "RUNNING",
]);

export function getScenarioSpec(scenario: string): SimulationScenarioSpec | undefined {
  return SCENARIO_MAP.get(scenario);
}

export function isSimulationActive(run: SimulationRun | null | undefined): boolean {
  return Boolean(run && ACTIVE_SIMULATION_STATUSES.has(run.status));
}

export function isSimulationBlockingStart(run: SimulationRun | null | undefined): boolean {
  return Boolean(run && BLOCKING_SIMULATION_STATUSES.has(run.status));
}

export function isSimulationStoppable(run: SimulationRun | null | undefined): boolean {
  return Boolean(run && STOPPABLE_SIMULATION_STATUSES.has(run.status));
}

export function getEffectiveLimits(
  scenario: SimulationScenario,
  workload: Pick<WorkloadConfig, "max_live_requests" | "max_live_rps">
): { maxRequests: number; maxRps: number } {
  const spec = SCENARIO_MAP.get(scenario);
  const scenarioMaxReq = spec?.maxRequests ?? 100;
  const scenarioMaxRps = spec?.maxRps ?? 4;
  const workloadMaxReq =
    typeof workload.max_live_requests === "number" && workload.max_live_requests > 0
      ? Math.floor(workload.max_live_requests)
      : scenarioMaxReq;
  const workloadMaxRps =
    typeof workload.max_live_rps === "number" && workload.max_live_rps > 0
      ? Math.floor(workload.max_live_rps)
      : scenarioMaxRps;
  return {
    maxRequests: Math.min(scenarioMaxReq, workloadMaxReq),
    maxRps: Math.min(scenarioMaxRps, workloadMaxRps),
  };
}

export function validateStartSimulationInput(
  req: {
    scenario: SimulationScenario;
    mode: SimulationMode;
    requests: number;
    rps: number;
  },
  workload: Pick<WorkloadConfig, "max_live_requests" | "max_live_rps">
): { valid: true; payload: StartSimulationRequest } | { valid: false; reason: string } {
  const spec = SCENARIO_MAP.get(req.scenario);
  if (!spec) {
    return { valid: false, reason: "Unsupported simulation scenario." };
  }
  if (req.mode === "live" && !spec.supportsLive) {
    return {
      valid: false,
      reason: `${spec.label} is offline-only on the backend (400 offline_only). Switch to Offline mode.`,
    };
  }
  const limits = getEffectiveLimits(req.scenario, workload);
  if (!Number.isInteger(req.requests) || req.requests < 1 || req.requests > limits.maxRequests) {
    return {
      valid: false,
      reason: `Request count must be a whole number between 1 and ${limits.maxRequests}.`,
    };
  }
  if (!Number.isInteger(req.rps) || req.rps < 1 || req.rps > limits.maxRps) {
    return {
      valid: false,
      reason: `Rate (RPS) must be a whole number between 1 and ${limits.maxRps}.`,
    };
  }
  return {
    valid: true,
    payload: {
      scenario: req.scenario,
      mode: req.mode,
      requests: req.requests,
      rps: req.rps,
    },
  };
}

export function simulationStatusClasses(status: SimulationStatus | string): string {
  switch (status) {
    case "QUEUED":
      return "border-sky-200 bg-sky-50 text-sky-900";
    case "RUNNING":
      return "border-teal-300 bg-teal-50 text-teal-900";
    case "STOPPING":
      return "border-amber-300 bg-amber-50 text-amber-900";
    case "COMPLETED":
      return "border-emerald-200 bg-emerald-50 text-emerald-900";
    case "STOPPED":
      return "border-slate-300 bg-slate-100 text-slate-800";
    case "FAILED":
      return "border-red-200 bg-red-50 text-red-900";
    case "NEEDS_REVIEW":
      return "border-red-400 bg-red-100 font-bold text-red-950";
    default:
      return "border-slate-200 bg-slate-100 text-slate-700";
  }
}

export function formatSimulationError(code: string | null | undefined): string {
  switch (code) {
    case "http_request_failed":
      return "One or more HTTP requests returned an unexpected status (http_request_failed).";
    case "worker_timeout":
      return "Simulation worker exceeded its execution deadline (worker_timeout).";
    case "queue_expired":
      return "Queued run expired before a worker picked it up (queue_expired).";
    case "fault_restoration_failed":
      return "Failed to restore catalog fault configuration to 0 ms (fault_restoration_failed). Manual review required.";
    case "simulation_failed":
      return "Simulation execution failed before completion (simulation_failed).";
    default:
      return code ? `Error code: ${code}` : "Unknown error";
  }
}
