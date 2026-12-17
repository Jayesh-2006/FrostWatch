import demoTelemetryRaw from "./demoTelemetry.json";
import evaluationComparisonRaw from "./evaluationComparison.json";
import foundationTelemetryRaw from "./foundationTelemetry.json";
import refinementMicroRaw from "./refinementMicro.json";
import responseLifecycleRaw from "./responseLifecycleReplay.json";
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
  suite?: string;
  scenario?: string;
  requests?: number;
  decision: WatcherDecision;
  incident?: IncidentRecord;
}

export const SAVED_REFINEMENT_ENTRIES: WatcherEvaluationEntry[] = (
  refinementMicroRaw as unknown as RawEvalLine[]
).map((row, idx) => ({
  record_key: row.incident
    ? `${row.incident.incident_id}::${row.suite ?? "default"}::${row.scenario ?? idx}`
    : `decision::${row.decision}::${row.suite ?? "default"}::${row.scenario ?? idx}`,
  suite: row.suite,
  scenario: row.scenario,
  requests: row.requests,
  decision: row.decision,
  provenance: "saved_fixture",
  source_label: "Saved Sandbox Evaluation Fixture (.local/refinement-micro.jsonl)",
  incident: row.incident ?? null,
}));

export const MOCK_LIFECYCLE_ENTRIES: WatcherEvaluationEntry[] = (
  responseLifecycleRaw as unknown as RawEvalLine[]
).map((row, idx) => ({
  record_key: row.incident
    ? `${row.incident.incident_id}::mock::${row.scenario ?? idx}`
    : `mock::${idx}`,
  scenario: row.scenario,
  decision: row.decision,
  provenance: "mock_lifecycle_replay",
  source_label:
    "Isolated Response Lifecycle Replay (frostwatch.response.Response — NOT Live AWS)",
  incident: row.incident ?? null,
}));

export const SAVED_EVALUATION_ENTRIES: WatcherEvaluationEntry[] = (
  evaluationComparisonRaw as unknown as RawEvalLine[]
).map((row, idx) => ({
  record_key: row.incident
    ? `${row.incident.incident_id}::${row.scenario ?? idx}`
    : `decision::${row.decision}::${row.scenario ?? idx}`,
  scenario: row.scenario,
  requests: row.requests,
  decision: row.decision,
  provenance: "saved_fixture",
  source_label: "Saved Baseline Evaluation Fixture (.local/intelligence-evidence-comparison.jsonl)",
  incident: row.incident ?? null,
}));
