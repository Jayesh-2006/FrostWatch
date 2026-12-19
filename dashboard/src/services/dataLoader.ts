import type {
  IncidentRecord,
  SandboxResult,
  SimulationRun,
  StartSimulationRequest,
  TelemetryCapture,
  WatcherDecision,
  WatcherEvaluationEntry,
  WorkloadConfig,
} from "../types/frostwatch";
import { decodeAccessTokenClaims } from "./cognitoAuth.ts";

export const MIN_POLL_INTERVAL_MS = 30000;
export const SIMULATION_POLL_INTERVAL_MS = 15000;

export class OperatorApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly isAuthFailure: boolean;
  readonly isPermissionDenied: boolean;
  readonly isConflict: boolean;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "OperatorApiError";
    this.status = status;
    this.code = code;
    this.isAuthFailure = status === 401;
    this.isPermissionDenied = status === 403;
    this.isConflict = status === 409;
  }
}

export interface ImportedBundle {
  evaluations: WatcherEvaluationEntry[];
  telemetry: TelemetryCapture | null;
  sourceName: string;
}

function isIncidentRecord(value: unknown): value is IncidentRecord {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.incident_id === "string" &&
    typeof obj.workload_id === "string" &&
    typeof obj.state === "string" &&
    Array.isArray(obj.evidence) &&
    Array.isArray(obj.proposed_actions)
  );
}

function isTelemetryCapture(value: unknown): value is TelemetryCapture {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    obj.summary !== null &&
    typeof obj.summary === "object" &&
    Array.isArray(obj.minutes)
  );
}

function isSandboxReplayList(value: unknown): value is Array<{
  suite?: string;
  scenario?: string;
  results?: SandboxResult[];
  sandbox_results?: SandboxResult[];
}> {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (item) =>
        item &&
        typeof item === "object" &&
        (Array.isArray((item as Record<string, unknown>).sandbox_results) ||
          Array.isArray((item as Record<string, unknown>).results))
    )
  );
}

/**
 * Parse local artifacts emitted by `python -m scripts.investigate` (.jsonl / .json),
 * `python -m scripts.telemetry` (.json), or Response lifecycle JSON exports.
 */
export function parseImportedText(rawText: string, fileName: string): ImportedBundle {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error("Selected file is empty.");
  }

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (isTelemetryCapture(parsed)) {
        return {
          evaluations: [],
          telemetry: parsed,
          sourceName: fileName,
        };
      }
      if (isSandboxReplayList(parsed)) {
        throw new Error(
          `${fileName} contains standalone sandbox_results without full incident envelopes. Import the full investigation JSONL (e.g., refinement-micro.jsonl) or an incident JSON.`
        );
      }
      if (Array.isArray(parsed)) {
        const evaluations = parseLines(parsed, fileName);
        return { evaluations, telemetry: null, sourceName: fileName };
      }
      if (parsed && typeof parsed === "object") {
        const evaluations = parseLines([parsed], fileName);
        return { evaluations, telemetry: null, sourceName: fileName };
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("standalone sandbox_results")) {
        throw err;
      }
      // Fall through to JSONL line-by-line parsing.
    }
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l, i) => {
      try {
        return JSON.parse(l) as unknown;
      } catch {
        throw new Error(`Invalid JSON on line ${i + 1} of ${fileName}.`);
      }
    });

  return {
    evaluations: parseLines(lines, fileName),
    telemetry: null,
    sourceName: fileName,
  };
}

function parseLines(rows: unknown[], fileName: string): WatcherEvaluationEntry[] {
  const entries: WatcherEvaluationEntry[] = [];
  rows.forEach((raw, idx) => {
    if (!raw || typeof raw !== "object") return;
    const obj = raw as Record<string, unknown>;

    if (isIncidentRecord(obj)) {
      entries.push({
        record_key: `${obj.incident_id}::import-${idx}`,
        decision: "anomaly",
        provenance: "imported_file",
        source_label: `Imported file (${fileName})`,
        incident: obj,
      });
      return;
    }

    if (typeof obj.decision === "string") {
      const inc = isIncidentRecord(obj.incident) ? obj.incident : null;
      const suite = typeof obj.suite === "string" ? obj.suite : undefined;
      const scenario = typeof obj.scenario === "string" ? obj.scenario : undefined;
      entries.push({
        record_key: inc
          ? `${inc.incident_id}::${suite ?? "import"}::${scenario ?? idx}`
          : `decision::${obj.decision}::${suite ?? "import"}::${scenario ?? idx}`,
        suite,
        scenario,
        requests: typeof obj.requests === "number" ? obj.requests : undefined,
        decision: obj.decision as WatcherDecision,
        provenance: "imported_file",
        source_label: `Imported file (${fileName})`,
        incident: inc,
      });
    }
  });

  if (entries.length === 0) {
    throw new Error(
      `No valid Frostwatch incident, watcher evaluation, or telemetry capture records found in ${fileName}.`
    );
  }
  return entries;
}

export interface LiveApiSnapshot {
  healthOk: boolean;
  paused: boolean | null;
  liveApplyEnabled: boolean | null;
  simulationFaultEnabled: boolean | null;
  telemetry: TelemetryCapture | null;
  evaluations: WatcherEvaluationEntry[];
  workload: WorkloadConfig | null;
  fetchedAt: string;
}

function assertValidAccessToken(bearerToken: string): string {
  const trimmed = bearerToken.trim();
  if (!trimmed) {
    throw new OperatorApiError(
      "Cognito access token is required to call the Operator API.",
      401,
      "missing_token"
    );
  }
  if (trimmed.split(".").length === 3) {
    try {
      decodeAccessTokenClaims(trimmed);
    } catch (err) {
      throw new OperatorApiError(
        err instanceof Error ? err.message : "Invalid Cognito access token.",
        401,
        "invalid_token"
      );
    }
  }
  return trimmed;
}

function buildHeaders(baseUrl: string, bearerToken?: string, jsonBody = false): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (baseUrl !== "/operator") {
    headers.Authorization = `Bearer ${assertValidAccessToken(bearerToken ?? "")}`;
  }
  if (jsonBody) {
    headers["Content-Type"] = "application/json";
  }
  return headers;
}

async function readApiError(res: Response, path: string): Promise<OperatorApiError> {
  try {
    const body = (await res.json()) as { error?: string; message?: string };
    const detail = body.message || body.error || `Operator API ${path} returned HTTP ${res.status}`;
    return new OperatorApiError(detail, res.status, body.error);
  } catch {
    return new OperatorApiError(`Operator API ${path} returned HTTP ${res.status}`, res.status);
  }
}

/**
 * Authenticated read-only polling client matching docs/INCIDENT_CONTRACT.md:
 * GET /health, GET /workloads/{id}/metrics, GET /incidents.
 */
export async function fetchLiveOperatorSnapshot(params: {
  baseUrl: string;
  workloadId: string;
  bearerToken?: string;
}): Promise<LiveApiSnapshot> {
  const base = params.baseUrl.replace(/\/+$/, "");
  if (!base) {
    throw new Error("Operator API base URL is required.");
  }
  const headers = buildHeaders(base, params.bearerToken);

  const getJson = async <T>(path: string): Promise<T> => {
    const res = await fetch(`${base}${path}`, { headers });
    if (!res.ok) {
      throw await readApiError(res, path);
    }
    return (await res.json()) as T;
  };

  const health = await getJson<{
    ok?: boolean;
    paused?: boolean;
    live_apply_enabled?: boolean;
    simulation_fault_enabled?: boolean;
  }>("/health");

  const metrics = await getJson<
    TelemetryCapture | { telemetry?: TelemetryCapture | null; workload?: WorkloadConfig; paused?: boolean }
  >(`/workloads/${encodeURIComponent(params.workloadId)}/metrics`);

  const incidentsResp = await getJson<
    IncidentRecord[] | { incidents?: IncidentRecord[] }
  >("/incidents");

  const rawIncidents = Array.isArray(incidentsResp)
    ? incidentsResp
    : Array.isArray(incidentsResp.incidents)
      ? incidentsResp.incidents
      : [];

  const telemetry = isTelemetryCapture(metrics)
    ? metrics
    : isTelemetryCapture((metrics as { telemetry?: TelemetryCapture | null }).telemetry)
      ? ((metrics as { telemetry: TelemetryCapture }).telemetry)
      : null;

  const workload =
    !isTelemetryCapture(metrics) && metrics.workload ? metrics.workload : null;

  const pausedVal =
    typeof health.paused === "boolean"
      ? health.paused
      : !isTelemetryCapture(metrics) && typeof metrics.paused === "boolean"
        ? metrics.paused
        : null;

  const liveApplyVal =
    typeof health.live_apply_enabled === "boolean" ? health.live_apply_enabled : null;

  const simulationFaultVal =
    typeof health.simulation_fault_enabled === "boolean"
      ? health.simulation_fault_enabled
      : null;

  return {
    healthOk: Boolean(health.ok ?? true),
    paused: pausedVal,
    liveApplyEnabled: liveApplyVal,
    simulationFaultEnabled: simulationFaultVal,
    telemetry,
    workload,
    evaluations: rawIncidents.map((inc) => ({
      record_key: inc.incident_id,
      decision: "anomaly",
      provenance: "live_api",
      source_label: `Live Operator API (${base})`,
      incident: inc,
    })),
    fetchedAt: new Date().toISOString(),
  };
}

/**
 * Fetch detailed incident record via GET /incidents/{id}.
 */
export async function fetchLiveIncidentDetail(params: {
  baseUrl: string;
  incidentId: string;
  bearerToken?: string;
}): Promise<IncidentRecord> {
  const base = params.baseUrl.replace(/\/+$/, "");
  const path = `/incidents/${encodeURIComponent(params.incidentId)}`;
  const res = await fetch(`${base}${path}`, {
    headers: buildHeaders(base, params.bearerToken),
  });
  if (!res.ok) {
    throw await readApiError(res, path);
  }
  const payload = (await res.json()) as IncidentRecord | { incident: IncidentRecord };
  return "incident" in payload && payload.incident ? payload.incident : (payload as IncidentRecord);
}

/**
 * Submit operator approval or rejection via POST /incidents/{id}/approve or /reject.
 * Only sends { proposal_digest }; backend checks operator group, live_apply_enabled, pause, and digest.
 */
export async function submitOperatorDecision(params: {
  baseUrl: string;
  incidentId: string;
  proposalDigest: string;
  decision: "approve" | "reject";
  bearerToken?: string;
}): Promise<IncidentRecord | null> {
  const base = params.baseUrl.replace(/\/+$/, "");
  const path = `/incidents/${encodeURIComponent(params.incidentId)}/${params.decision}`;
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: buildHeaders(base, params.bearerToken, true),
    body: JSON.stringify({ proposal_digest: params.proposalDigest }),
  });
  if (!res.ok) {
    throw await readApiError(res, path);
  }
  try {
    const payload = (await res.json()) as IncidentRecord | { incident?: IncidentRecord };
    if ("incident" in payload && payload.incident) return payload.incident;
    if ("incident_id" in payload) return payload as IncidentRecord;
  } catch {
    return null;
  }
  return null;
}

/**
 * Toggle global agent pause / kill switch via POST /workloads/{id}/pause.
 */
export async function toggleWorkloadPause(params: {
  baseUrl: string;
  workloadId: string;
  paused: boolean;
  bearerToken?: string;
}): Promise<{ paused: boolean }> {
  const base = params.baseUrl.replace(/\/+$/, "");
  const path = `/workloads/${encodeURIComponent(params.workloadId)}/pause`;
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: buildHeaders(base, params.bearerToken, true),
    body: JSON.stringify({ paused: params.paused }),
  });
  if (!res.ok) {
    throw await readApiError(res, path);
  }
  const data = (await res.json()) as { paused?: boolean };
  return { paused: typeof data.paused === "boolean" ? data.paused : params.paused };
}

function buildStrictTokenHeaders(bearerToken: string, jsonBody = false): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    Authorization: `Bearer ${assertValidAccessToken(bearerToken)}`,
  };
  if (jsonBody) {
    headers["Content-Type"] = "application/json";
  }
  return headers;
}

function parseSimulationEnvelope(payload: unknown): SimulationRun | null {
  if (!payload || typeof payload !== "object") return null;
  const raw = (payload as { simulation?: unknown }).simulation;
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object") return null;
  const sim = raw as SimulationRun;
  if (typeof sim.simulation_id !== "string" || typeof sim.status !== "string") {
    return null;
  }
  return sim;
}

/**
 * Read current/latest simulation run via GET /workloads/{id}/simulations.
 */
export async function fetchLatestSimulation(params: {
  baseUrl: string;
  workloadId: string;
  bearerToken: string;
}): Promise<SimulationRun | null> {
  const base = params.baseUrl.replace(/\/+$/, "");
  if (!base) {
    throw new Error("Operator API base URL is required.");
  }
  const path = `/workloads/${encodeURIComponent(params.workloadId)}/simulations`;
  const res = await fetch(`${base}${path}`, {
    headers: buildStrictTokenHeaders(params.bearerToken),
  });
  if (!res.ok) {
    throw await readApiError(res, path);
  }
  const data = (await res.json()) as unknown;
  return parseSimulationEnvelope(data);
}

/**
 * Read a specific simulation run via GET /workloads/{id}/simulations/{simulationId}.
 */
export async function fetchSimulationById(params: {
  baseUrl: string;
  workloadId: string;
  simulationId: string;
  bearerToken: string;
}): Promise<SimulationRun | null> {
  const base = params.baseUrl.replace(/\/+$/, "");
  if (!base) {
    throw new Error("Operator API base URL is required.");
  }
  const path = `/workloads/${encodeURIComponent(params.workloadId)}/simulations/${encodeURIComponent(params.simulationId)}`;
  const res = await fetch(`${base}${path}`, {
    headers: buildStrictTokenHeaders(params.bearerToken),
  });
  if (!res.ok) {
    throw await readApiError(res, path);
  }
  const data = (await res.json()) as unknown;
  return parseSimulationEnvelope(data);
}

/**
 * Start a bounded workload simulation via POST /workloads/{id}/simulations.
 * Sends strictly { scenario, mode, requests, rps } per docs/SIMULATOR_API.md.
 */
export async function startSimulation(params: {
  baseUrl: string;
  workloadId: string;
  request: StartSimulationRequest;
  bearerToken: string;
}): Promise<SimulationRun> {
  const base = params.baseUrl.replace(/\/+$/, "");
  if (!base) {
    throw new Error("Operator API base URL is required.");
  }
  const path = `/workloads/${encodeURIComponent(params.workloadId)}/simulations`;
  const body: StartSimulationRequest = {
    scenario: params.request.scenario,
    mode: params.request.mode,
    requests: params.request.requests,
    rps: params.request.rps,
  };
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: buildStrictTokenHeaders(params.bearerToken, true),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw await readApiError(res, path);
  }
  const sim = parseSimulationEnvelope(await res.json());
  if (!sim) {
    throw new OperatorApiError("Simulator API returned an unexpected response shape.", res.status, "invalid_response");
  }
  return sim;
}

/**
 * Request cancellation of a queued or running simulation via
 * POST /workloads/{id}/simulations/{simulationId}/stop with an empty JSON object.
 */
export async function stopSimulation(params: {
  baseUrl: string;
  workloadId: string;
  simulationId: string;
  bearerToken: string;
}): Promise<SimulationRun> {
  const base = params.baseUrl.replace(/\/+$/, "");
  if (!base) {
    throw new Error("Operator API base URL is required.");
  }
  const path = `/workloads/${encodeURIComponent(params.workloadId)}/simulations/${encodeURIComponent(params.simulationId)}/stop`;
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: buildStrictTokenHeaders(params.bearerToken, true),
    body: "{}",
  });
  if (!res.ok) {
    throw await readApiError(res, path);
  }
  const sim = parseSimulationEnvelope(await res.json());
  if (!sim) {
    throw new OperatorApiError("Simulator API returned an unexpected response shape.", res.status, "invalid_response");
  }
  return sim;
}
