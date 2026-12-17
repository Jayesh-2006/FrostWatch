import type {
  IncidentRecord,
  TelemetryCapture,
  WatcherDecision,
  WatcherEvaluationEntry,
  WorkloadConfig,
} from "../types/frostwatch";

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

/**
 * Parse local artifacts emitted by `python -m scripts.investigate` (.jsonl / .json)
 * or `python -m scripts.telemetry` (.json).
 */
export function parseImportedText(rawText: string, fileName: string): ImportedBundle {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error("Selected file is empty.");
  }

  // Try single JSON object/array first.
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
      if (Array.isArray(parsed)) {
        const evaluations = parseLines(parsed, fileName);
        return { evaluations, telemetry: null, sourceName: fileName };
      }
      if (parsed && typeof parsed === "object") {
        const evaluations = parseLines([parsed], fileName);
        return { evaluations, telemetry: null, sourceName: fileName };
      }
    } catch {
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
      entries.push({
        record_key: inc
          ? `${inc.incident_id}::${String(obj.scenario ?? idx)}`
          : `decision::${obj.decision}::${String(obj.scenario ?? idx)}`,
        scenario: typeof obj.scenario === "string" ? obj.scenario : undefined,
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
  telemetry: TelemetryCapture | null;
  evaluations: WatcherEvaluationEntry[];
  workload: WorkloadConfig | null;
  fetchedAt: string;
}

/**
 * Optional read-only polling client for the P1.12/P1.13 Operator API defined in PROJECT_SPEC.md:
 * GET /health, GET /workloads/{id}/metrics, GET /incidents.
 * Never fabricates responses if endpoints are not deployed yet.
 */
export async function fetchLiveOperatorSnapshot(params: {
  baseUrl: string;
  workloadId: string;
  bearerToken?: string;
}): Promise<LiveApiSnapshot> {
  const base = params.baseUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = { Accept: "application/json" };
  if (params.bearerToken?.trim()) {
    headers["Authorization"] = `Bearer ${params.bearerToken.trim()}`;
  }

  const getJson = async <T>(path: string): Promise<T> => {
    const res = await fetch(`${base}${path}`, { headers });
    if (!res.ok) {
      throw new Error(`Operator API ${path} returned HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  };

  const health = await getJson<{ ok?: boolean; paused?: boolean }>("/health");
  const metrics = await getJson<
    TelemetryCapture | { telemetry?: TelemetryCapture; workload?: WorkloadConfig; paused?: boolean }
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
    : isTelemetryCapture((metrics as { telemetry?: TelemetryCapture }).telemetry)
      ? (metrics as { telemetry: TelemetryCapture }).telemetry
      : null;

  const workload =
    !isTelemetryCapture(metrics) && metrics.workload ? metrics.workload : null;

  return {
    healthOk: Boolean(health.ok ?? true),
    paused: typeof health.paused === "boolean" ? health.paused : null,
    telemetry,
    workload,
    evaluations: rawIncidents.map((inc, idx) => ({
      record_key: `${inc.incident_id}::live-${idx}`,
      decision: "anomaly",
      provenance: "live_api",
      source_label: `Live Operator API (${base})`,
      incident: inc,
    })),
    fetchedAt: new Date().toISOString(),
  };
}
