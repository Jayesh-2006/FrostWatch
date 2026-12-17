import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { parseImportedText } from "../src/services/dataLoader.ts";
import {
  deriveSnowLevel,
  formatDelta,
  formatPercent,
  formatUtcTime,
  labelActionType,
  labelIncidentType,
} from "../src/utils/formatters.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, "../src/fixtures");

test("saved evaluation fixture conforms to INCIDENT_CONTRACT v1", () => {
  const evalRows = JSON.parse(
    fs.readFileSync(path.join(FIXTURES_DIR, "evaluationComparison.json"), "utf8")
  );
  assert.equal(evalRows.length, 6);
  assert.equal(evalRows[0].decision, "normal");
  assert.equal(evalRows[0].incident, undefined);

  const jsonlText = evalRows.map((r: unknown) => JSON.stringify(r)).join("\n");
  const parsed = parseImportedText(jsonlText, "intelligence-evidence-comparison.jsonl");
  assert.equal(parsed.telemetry, null);
  assert.equal(parsed.evaluations.length, 6);

  const anomalies = parsed.evaluations.filter((e) => e.incident !== null);
  assert.equal(anomalies.length, 5);
  const uniqueKeys = new Set(parsed.evaluations.map((e) => e.record_key));
  assert.equal(uniqueKeys.size, 6);

  for (const item of anomalies) {
    const inc = item.incident!;
    assert.equal(inc.schema_version, 1);
    assert.equal(inc.workload_id, "frosty-finds");
    assert.ok(["PLANNED", "OBSERVED"].includes(inc.state));
    assert.equal(inc.evidence.length, 3);
    assert.deepEqual(
      inc.evidence.map((b) => b.id),
      ["traffic", "login", "catalog"]
    );
    assert.equal(inc.proposed_actions[0].type, "observe");
  }

  const snow = deriveSnowLevel(parsed.evaluations);
  assert.equal(snow.level, "Snowstorm");
});

test("parseImportedText handles telemetry capture JSON and additive P1.8+ fields", () => {
  const foundationRaw = fs.readFileSync(
    path.join(FIXTURES_DIR, "foundationTelemetry.json"),
    "utf8"
  );
  const telBundle = parseImportedText(foundationRaw, "foundation-live-telemetry.json");
  assert.equal(telBundle.evaluations.length, 0);
  assert.ok(telBundle.telemetry);
  assert.equal(telBundle.telemetry.minutes.length, 12);
  assert.equal(telBundle.telemetry.summary.app_requests, 31);

  const evalRows = JSON.parse(
    fs.readFileSync(path.join(FIXTURES_DIR, "evaluationComparison.json"), "utf8")
  );
  const floodIncident = structuredClone(evalRows[3].incident);
  floodIncident.state = "PENDING_APPROVAL";
  floodIncident.validation = {
    status: "validated",
    sample_count: 72,
    candidate_comparisons: [
      {
        action_id: floodIncident.proposed_actions[1].action_id,
        verdict: "accepted",
        estimated_legit_impact_pct: 0.0,
        suspicious_restricted_pct: 94.4,
      },
    ],
  };
  floodIncident.policy = {
    decision: "RequestApproval",
    proposal_digest: "sha256:abc123",
  };
  const importedExt = parseImportedText(JSON.stringify(floodIncident), "p1_8_incident.json");
  assert.equal(importedExt.evaluations.length, 1);
  assert.equal(importedExt.evaluations[0].incident?.validation?.sample_count, 72);
  assert.equal(importedExt.evaluations[0].incident?.policy?.decision, "RequestApproval");
});

test("parseImportedText rejects empty or invalid files", () => {
  assert.throws(() => parseImportedText("   ", "empty.json"), /empty/i);
  assert.throws(() => parseImportedText("{not-json", "bad.jsonl"), /Invalid JSON/);
  assert.throws(() => parseImportedText('{"foo": 1}', "unknown.json"), /No valid Frostwatch/);
});

test("formatters handle null metrics and deltas cleanly", () => {
  assert.equal(formatUtcTime(null), "—");
  assert.equal(formatPercent(null), "—");
  assert.equal(formatPercent(0.75, 0), "75%");
  assert.equal(labelIncidentType("slow_database"), "Slow Dependency");
  assert.equal(labelActionType("waf_rate_limit"), "WAF Rate Limit");
  assert.deepEqual(formatDelta(null, 10, "ms"), { label: "—", direction: "na" });
  assert.deepEqual(formatDelta(72, 24, "count"), {
    label: "+48 (3.0×)",
    direction: "up",
  });
});
