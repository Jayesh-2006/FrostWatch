import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  parseImportedText,
  submitOperatorDecision,
  toggleWorkloadPause,
} from "../src/services/dataLoader.ts";
import {
  deriveSnowLevel,
  formatDelta,
  formatPercent,
  formatRemainingUntil,
  formatUtcTime,
  isCacheEstimate,
  isRateEstimate,
  labelActionType,
  labelIncidentType,
} from "../src/utils/formatters.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, "../src/fixtures");

test("saved P1.8 refinement fixture preserves suites and sandbox_results", () => {
  const rows = JSON.parse(
    fs.readFileSync(path.join(FIXTURES_DIR, "refinementMicro.json"), "utf8")
  );
  assert.equal(rows.length, 10);

  const jsonlText = rows.map((r: unknown) => JSON.stringify(r)).join("\n");
  const parsed = parseImportedText(jsonlText, "refinement-micro.jsonl");
  assert.equal(parsed.evaluations.length, 10);

  const uniqueKeys = new Set(parsed.evaluations.map((e) => e.record_key));
  assert.equal(uniqueKeys.size, 10);

  const heldOutFlood = parsed.evaluations.find(
    (e) => e.suite === "held_out" && e.scenario === "flood"
  );
  assert.ok(heldOutFlood?.incident);
  assert.equal(heldOutFlood.incident.state, "PLANNED");
  const rateSandbox = heldOutFlood.incident.sandbox_results?.find((s) =>
    s.action_id.endsWith(":rate_login")
  );
  assert.ok(rateSandbox);
  assert.equal(rateSandbox.method, "rolling_rate_replay");
  assert.equal(rateSandbox.reason, "synthetic_identity_cannot_clear_source_ip_rule");
  assert.ok(isRateEstimate(rateSandbox.estimate));
  assert.equal(rateSandbox.estimate.suspicious_proxy_reduced, 26);

  const heldOutSlow = parsed.evaluations.find(
    (e) => e.suite === "held_out" && e.scenario === "slow"
  );
  const cacheSandbox = heldOutSlow?.incident?.sandbox_results?.find((s) =>
    s.action_id.endsWith(":cache_catalog")
  );
  assert.ok(cacheSandbox);
  assert.ok(isCacheEstimate(cacheSandbox.estimate));
  assert.ok(cacheSandbox.cache_observation);
  assert.equal(cacheSandbox.cache_observation.source, "isolated_storefront");
});

test("saved P1.9-P1.11 mock lifecycle fixture covers approval, execution, verification, rollback, and NEEDS_REVIEW", () => {
  const cases = JSON.parse(
    fs.readFileSync(path.join(FIXTURES_DIR, "responseLifecycleReplay.json"), "utf8")
  );
  assert.equal(cases.length, 6);
  const states = cases.map((c: { incident: { state: string } }) => c.incident.state);
  assert.deepEqual(states, [
    "PENDING_APPROVAL",
    "EXPIRED",
    "REJECTED",
    "RESOLVED",
    "ROLLED_BACK",
    "NEEDS_REVIEW",
  ]);

  const resolved = cases[3].incident;
  assert.equal(resolved.execution.status, "confirmed");
  assert.equal(resolved.verification.status, "recovered");
  assert.ok(resolved.verification.before_after.before);
  assert.ok(resolved.verification.before_after.after);
  assert.ok(resolved.incident_report);
  assert.ok(resolved.audit_events.length >= 4);

  const rolledBack = cases[4].incident;
  assert.equal(rolledBack.verification.status, "regression");
  assert.equal(rolledBack.rollback.status, "restored");
  assert.equal(rolledBack.verification.rollback_verified, true);

  const needsReview = cases[5].incident;
  assert.equal(needsReview.rollback.status, "failed");
  const snow = deriveSnowLevel(
    cases.map((c: { scenario: string; decision: "anomaly"; incident: unknown }, idx: number) => ({
      record_key: `mock::${idx}`,
      scenario: c.scenario,
      decision: c.decision,
      provenance: "mock_lifecycle_replay",
      source_label: "mock",
      incident: c.incident,
    }))
  );
  assert.equal(snow.level, "Whiteout");
});

test("parseImportedText handles telemetry capture JSON and rejects invalid files", () => {
  const foundationRaw = fs.readFileSync(
    path.join(FIXTURES_DIR, "foundationTelemetry.json"),
    "utf8"
  );
  const telBundle = parseImportedText(foundationRaw, "foundation-live-telemetry.json");
  assert.equal(telBundle.evaluations.length, 0);
  assert.ok(telBundle.telemetry);
  assert.equal(telBundle.telemetry.minutes.length, 12);

  assert.throws(() => parseImportedText("   ", "empty.json"), /empty/i);
  assert.throws(() => parseImportedText("{not-json", "bad.jsonl"), /Invalid JSON/);
  assert.throws(() => parseImportedText('{"foo": 1}', "unknown.json"), /No valid Frostwatch/);
});

test("authenticated operator API helpers enforce bearer token and never fake responses", async () => {
  await assert.rejects(
    () =>
      submitOperatorDecision({
        baseUrl: "https://api.example.invalid",
        incidentId: "inc-1",
        proposalDigest: "abc",
        decision: "approve",
        bearerToken: "",
      }),
    /bearer token/i
  );

  await assert.rejects(
    () =>
      toggleWorkloadPause({
        baseUrl: "https://api.example.invalid",
        workloadId: "frosty-finds",
        paused: true,
        bearerToken: "",
      }),
    /bearer token/i
  );

  const origFetch = globalThis.fetch;
  let capturedInit: RequestInit | undefined;
  let capturedUrl = "";
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedInit = init;
    return new Response(
      JSON.stringify({ error: "approval_digest_mismatch", message: "Digest mismatch" }),
      { status: 409, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    await assert.rejects(
      () =>
        submitOperatorDecision({
          baseUrl: "https://api.example.invalid/",
          incidentId: "inc-1",
          proposalDigest: "deadbeef",
          decision: "approve",
          bearerToken: "jwt-token",
        }),
      /Digest mismatch/
    );
    assert.equal(capturedUrl, "https://api.example.invalid/incidents/inc-1/approve");
    assert.equal(capturedInit?.method, "POST");
    assert.equal(capturedInit?.body, JSON.stringify({ proposal_digest: "deadbeef" }));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("formatters handle null metrics, deltas, and approval expiry", () => {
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
  assert.equal(formatRemainingUntil("2020-01-01T00:00:00Z", Date.now()).expired, true);
  assert.equal(
    formatRemainingUntil(new Date(1_000_000 + 95_000).toISOString(), 1_000_000).label,
    "1m 35s remaining"
  );
});
