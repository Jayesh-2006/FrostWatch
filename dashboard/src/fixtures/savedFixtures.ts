import demoTelemetryRaw from "./demoTelemetry.json";
import evaluationComparisonRaw from "./evaluationComparison.json";
import foundationTelemetryRaw from "./foundationTelemetry.json";
import workloadRaw from "./workload.json";
import type {
  IncidentRecord,
  TelemetryCapture,
  WatcherDecision,
  WatcherEvaluationEntry,
  WorkloadConfig,
} from "../types/frostwatch";

export const SAVED_WORKLOAD: WorkloadConfig = workloadRaw as WorkloadConfig;

export const CAPTURED_FOUNDATION_TELEMETRY: TelemetryCapture =
  foundationTelemetryRaw as unknown as TelemetryCapture;

export const CAPTURED_DEMO_TELEMETRY: TelemetryCapture =
  demoTelemetryRaw as unknown as TelemetryCapture;

interface RawEvalLine {
  scenario?: string;
  requests?: number;
  decision: WatcherDecision;
  incident?: IncidentRecord;
}

export const SAVED_EVALUATION_ENTRIES: WatcherEvaluationEntry[] = (
  evaluationComparisonRaw as RawEvalLine[]
).map((row, idx) => ({
  record_key: row.incident
    ? `${row.incident.incident_id}::${row.scenario ?? idx}`
    : `decision::${row.decision}::${row.scenario ?? idx}`,
  scenario: row.scenario,
  requests: row.requests,
  decision: row.decision,
  provenance: "saved_fixture",
  source_label: "Saved P1.6/P1.7 Fixture (.local/intelligence-evidence-comparison.jsonl)",
  incident: row.incident ?? null,
}));
