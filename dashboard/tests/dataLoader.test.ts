import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildAuthSessionFromAccessToken,
  buildCognitoAuthorizeUrl,
  decodeAccessTokenClaims,
  resolveCognitoUrls,
} from "../src/services/cognitoAuth.ts";
import {
  MIN_POLL_INTERVAL_MS,
  OperatorApiError,
  fetchLiveOperatorSnapshot,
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

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.mock-signature`;
}

test("saved sandbox refinement fixture preserves suites and sandbox_results", () => {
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

test("saved mock lifecycle fixture covers approval, execution, verification, rollback, and NEEDS_REVIEW", () => {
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

test("cognito auth validates access tokens, rejects ID tokens, tracks group roles, and builds S256 PKCE URLs", async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const readerJwt = makeJwt({
    sub: "11111111-1111-4111-8111-111111111111",
    username: "auditor",
    token_use: "access",
    "cognito:groups": ["readers"],
    exp: nowSec + 900,
    client_id: "client-123",
  });
  const operatorJwt = makeJwt({
    sub: "22222222-2222-4222-8222-222222222222",
    username: "oncall",
    token_use: "access",
    "cognito:groups": ["operators"],
    exp: nowSec + 900,
  });
  const idTokenJwt = makeJwt({
    sub: "22222222-2222-4222-8222-222222222222",
    token_use: "id",
    "cognito:groups": ["operators"],
    exp: nowSec + 900,
  });
  const expiredJwt = makeJwt({
    sub: "22222222-2222-4222-8222-222222222222",
    token_use: "access",
    "cognito:groups": ["readers"],
    exp: nowSec - 10,
  });

  const readerSession = buildAuthSessionFromAccessToken(readerJwt, "pkce");
  assert.equal(readerSession.role, "reader");
  assert.equal(readerSession.username, "auditor");

  const operatorClaims = decodeAccessTokenClaims(operatorJwt);
  assert.equal(operatorClaims.role, "operator");

  assert.throws(() => decodeAccessTokenClaims(idTokenJwt), /ID tokens cannot access/i);
  assert.throws(() => decodeAccessTokenClaims(expiredJwt), /expired/i);

  const resolved = resolveCognitoUrls("https://frostwatch-demo.auth.ap-southeast-2.amazoncognito.com");
  assert.equal(
    resolved.loginUrl,
    "https://frostwatch-demo.auth.ap-southeast-2.amazoncognito.com/oauth2/authorize"
  );
  assert.equal(
    resolved.tokenUrl,
    "https://frostwatch-demo.auth.ap-southeast-2.amazoncognito.com/oauth2/token"
  );

  const authorizeUrl = await buildCognitoAuthorizeUrl({
    cognito: {
      loginUrl: resolved.loginUrl,
      tokenUrl: resolved.tokenUrl,
      clientId: "client-123",
      redirectUri: "http://localhost:5174/",
    },
    verifier: "verifier-example-0123456789abcdef0123456789",
    state: "state-xyz",
  });
  const parsedUrl = new URL(authorizeUrl);
  assert.equal(parsedUrl.searchParams.get("response_type"), "code");
  assert.equal(parsedUrl.searchParams.get("code_challenge_method"), "S256");
  assert.equal(parsedUrl.searchParams.get("scope"), "openid aws.cognito.signin.user.admin");
  assert.equal(parsedUrl.searchParams.get("state"), "state-xyz");
  assert.ok(MIN_POLL_INTERVAL_MS >= 30000);
});

test("operator API client forwards access token, parses live_apply_enabled, preserves null telemetry, and never fakes responses", async () => {
  await assert.rejects(
    () =>
      submitOperatorDecision({
        baseUrl: "https://api.example.invalid",
        incidentId: "inc-1",
        proposalDigest: "abc",
        decision: "approve",
        bearerToken: "",
      }),
    /access token is required/i
  );

  await assert.rejects(
    () =>
      toggleWorkloadPause({
        baseUrl: "https://api.example.invalid",
        workloadId: "frosty-finds",
        paused: true,
        bearerToken: "",
      }),
    /access token is required/i
  );

  const nowSec = Math.floor(Date.now() / 1000);
  const accessToken = makeJwt({
    sub: "22222222-2222-4222-8222-222222222222",
    token_use: "access",
    "cognito:groups": ["operators"],
    exp: nowSec + 900,
  });

  const origFetch = globalThis.fetch;
  const seenAuthHeaders: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (headers.Authorization) seenAuthHeaders.push(headers.Authorization);

    if (url.endsWith("/health")) {
      return new Response(JSON.stringify({ ok: true, paused: false, live_apply_enabled: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/workloads/frosty-finds/metrics")) {
      return new Response(JSON.stringify({ telemetry: null, workload: null, paused: false }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/incidents")) {
      return new Response(JSON.stringify({ incidents: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({ error: "live_apply_disabled", message: "live apply disabled" }),
      { status: 409, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    const snap = await fetchLiveOperatorSnapshot({
      baseUrl: "https://api.example.invalid/operator/",
      workloadId: "frosty-finds",
      bearerToken: accessToken,
    });
    assert.equal(snap.liveApplyEnabled, false);
    assert.equal(snap.paused, false);
    assert.equal(snap.telemetry, null);
    assert.equal(snap.evaluations.length, 0);
    assert.equal(seenAuthHeaders[0], `Bearer ${accessToken}`);

    await assert.rejects(
      () =>
        submitOperatorDecision({
          baseUrl: "https://api.example.invalid/operator/",
          incidentId: "inc-1",
          proposalDigest: "a".repeat(64),
          decision: "approve",
          bearerToken: accessToken,
        }),
      (err: unknown) => err instanceof OperatorApiError && err.status === 409 && err.isConflict
    );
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
