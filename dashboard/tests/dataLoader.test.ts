import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildAuthSessionFromAccessToken,
  buildCognitoAuthorizeUrl,
  buildCognitoLogoutUrl,
  decodeAccessTokenClaims,
  refreshCognitoAccessToken,
  resolveCognitoUrls,
} from "../src/services/cognitoAuth.ts";
import {
  DEFAULT_POLL_INTERVAL_MS,
  MIN_POLL_INTERVAL_MS,
  OperatorApiError,
  SIMULATION_POLL_INTERVAL_MS,
  fetchLatestSimulation,
  fetchLiveOperatorSnapshot,
  fetchSimulationById,
  parseImportedText,
  startSimulation,
  stopSimulation,
  submitOperatorDecision,
  toggleWorkloadPause,
} from "../src/services/dataLoader.ts";
import {
  deriveAppRates,
  deriveRequestRates,
  deriveSnowLevel,
  deriveTelemetryFreshness,
  formatDelta,
  formatPercent,
  formatRemainingUntil,
  formatRps,
  formatUtcTime,
  isCacheEstimate,
  isRateEstimate,
  labelActionType,
  labelIncidentType,
} from "../src/utils/formatters.ts";
import {
  formatSimulationError,
  getEffectiveLimits,
  isSimulationActive,
  isSimulationBlockingStart,
  isSimulationStoppable,
  validateStartSimulationInput,
} from "../src/utils/simulation.ts";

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

test("cognito auth validates access tokens, rejects ID tokens, tracks group roles, builds PKCE & logout URLs, and refreshes tokens", async () => {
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

  const logoutUrl = new URL(
    buildCognitoLogoutUrl({
      loginUrl: resolved.loginUrl,
      tokenUrl: resolved.tokenUrl,
      clientId: "client-123",
      logoutUri: "http://localhost:5174/",
    })
  );
  assert.equal(
    logoutUrl.origin + logoutUrl.pathname,
    "https://frostwatch-demo.auth.ap-southeast-2.amazoncognito.com/logout"
  );
  assert.equal(logoutUrl.searchParams.get("client_id"), "client-123");
  assert.equal(logoutUrl.searchParams.get("logout_uri"), "http://localhost:5174/");

  let capturedRefreshBody = "";
  const refreshed = await refreshCognitoAccessToken({
    tokenUrl: resolved.tokenUrl,
    clientId: "client-123",
    refreshToken: "old-refresh-token",
    fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
      capturedRefreshBody = String(init?.body ?? "");
      return new Response(JSON.stringify({ access_token: operatorJwt }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch,
  });
  assert.equal(refreshed.role, "operator");
  assert.equal(refreshed.refreshToken, "old-refresh-token");
  assert.match(capturedRefreshBody, /grant_type=refresh_token/);
  assert.match(capturedRefreshBody, /refresh_token=old-refresh-token/);

  assert.equal(MIN_POLL_INTERVAL_MS, 3000);
  assert.equal(DEFAULT_POLL_INTERVAL_MS, 3000);
  assert.ok(SIMULATION_POLL_INTERVAL_MS >= 15000 && SIMULATION_POLL_INTERVAL_MS <= 30000);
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
    assert.equal(snap.simulationFaultEnabled, null);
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

test("simulation validation enforces SIMULATOR_API limits, live/offline support, and status transitions", () => {
  const workload = { max_live_requests: 80, max_live_rps: 3 };
  assert.deepEqual(getEffectiveLimits("normal", workload), { maxRequests: 60, maxRps: 2 });
  assert.deepEqual(getEffectiveLimits("flash", workload), { maxRequests: 80, maxRps: 3 });
  assert.deepEqual(getEffectiveLimits("slow", workload), { maxRequests: 40, maxRps: 2 });

  const validNormal = validateStartSimulationInput(
    { scenario: "normal", mode: "live", requests: 12, rps: 2 },
    workload
  );
  assert.equal(validNormal.valid, true);

  for (const scenario of ["flood", "scrape", "mixed"] as const) {
    const liveRes = validateStartSimulationInput(
      { scenario, mode: "live", requests: 12, rps: 2 },
      workload
    );
    assert.equal(liveRes.valid, true);

    const overCap = validateStartSimulationInput(
      { scenario, mode: "live", requests: 81, rps: 3 },
      workload
    );
    assert.equal(overCap.valid, false);

    const offlineRes = validateStartSimulationInput(
      { scenario, mode: "offline", requests: 24, rps: 3 },
      workload
    );
    assert.equal(offlineRes.valid, true);
  }

  assert.equal(
    validateStartSimulationInput(
      { scenario: "normal", mode: "live", requests: 12.5, rps: 2 },
      workload
    ).valid,
    false
  );
  assert.equal(
    validateStartSimulationInput(
      { scenario: "normal", mode: "live", requests: 61, rps: 2 },
      workload
    ).valid,
    false
  );

  const mkRun = (status: string) => ({
    simulation_id: "sim-1",
    scenario: "slow",
    mode: "live",
    requests: 12,
    rps: 2,
    status,
    created_at: "2026-12-19T00:00:00Z",
    updated_at: "2026-12-19T00:00:05Z",
    requested_by: "22222222-2222-4222-8222-222222222222",
    completed_requests: 6,
    statuses: { "200": 6 },
    fault_restored: false,
    error: null,
  });

  assert.equal(isSimulationActive(mkRun("QUEUED")), true);
  assert.equal(isSimulationActive(mkRun("RUNNING")), true);
  assert.equal(isSimulationActive(mkRun("STOPPING")), true);
  assert.equal(isSimulationActive(mkRun("NEEDS_REVIEW")), false);
  assert.equal(isSimulationBlockingStart(mkRun("NEEDS_REVIEW")), true);
  assert.equal(isSimulationBlockingStart(mkRun("COMPLETED")), false);
  assert.equal(isSimulationStoppable(mkRun("RUNNING")), true);
  assert.equal(isSimulationStoppable(mkRun("STOPPING")), false);
  assert.match(formatSimulationError("fault_restoration_failed"), /0 ms/);
});

test("simulation API client enforces access token, exact 4-field start body, empty stop body, and error codes", async () => {
  await assert.rejects(
    () =>
      fetchLatestSimulation({
        baseUrl: "https://api.example.invalid/operator",
        workloadId: "frosty-finds",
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

  const sampleRun = {
    simulation_id: "sim-abc",
    scenario: "normal",
    mode: "live",
    requests: 12,
    rps: 2,
    status: "QUEUED",
    created_at: "2026-12-19T00:00:00Z",
    updated_at: "2026-12-19T00:00:00Z",
    requested_by: "22222222-2222-4222-8222-222222222222",
    completed_requests: 0,
    statuses: {},
    fault_restored: null,
    error: null,
  };

  const origFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body: string | null; auth: string | undefined }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      url,
      method,
      body: init?.body ? String(init.body) : null,
      auth: headers.Authorization,
    });

    if (method === "GET" && url.endsWith("/simulations")) {
      return new Response(JSON.stringify({ simulation: null }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (method === "POST" && url.endsWith("/simulations")) {
      return new Response(JSON.stringify({ simulation: sampleRun }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (method === "GET" && url.endsWith("/simulations/sim-abc")) {
      return new Response(JSON.stringify({ simulation: { ...sampleRun, status: "RUNNING", completed_requests: 4 } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (method === "POST" && url.endsWith("/simulations/sim-abc/stop")) {
      return new Response(JSON.stringify({ simulation: { ...sampleRun, status: "STOPPING" } }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: "fault_disabled", message: "fault disabled" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const initial = await fetchLatestSimulation({
      baseUrl: "https://api.example.invalid/operator/",
      workloadId: "frosty-finds",
      bearerToken: accessToken,
    });
    assert.equal(initial, null);

    const started = await startSimulation({
      baseUrl: "https://api.example.invalid/operator/",
      workloadId: "frosty-finds",
      request: { scenario: "normal", mode: "live", requests: 12, rps: 2 },
      bearerToken: accessToken,
    });
    assert.equal(started.simulation_id, "sim-abc");
    assert.deepEqual(
      JSON.parse(calls[1].body ?? "{}"),
      { scenario: "normal", mode: "live", requests: 12, rps: 2 }
    );
    assert.equal(calls[1].auth, `Bearer ${accessToken}`);

    const polled = await fetchSimulationById({
      baseUrl: "https://api.example.invalid/operator/",
      workloadId: "frosty-finds",
      simulationId: "sim-abc",
      bearerToken: accessToken,
    });
    assert.equal(polled?.status, "RUNNING");

    const stopped = await stopSimulation({
      baseUrl: "https://api.example.invalid/operator/",
      workloadId: "frosty-finds",
      simulationId: "sim-abc",
      bearerToken: accessToken,
    });
    assert.equal(stopped.status, "STOPPING");
    assert.equal(calls[3].body, "{}");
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
  assert.equal(formatRps(null), "—");
  assert.equal(formatRps(0), "0.00 req/s");
  assert.equal(formatRps(0.75), "0.75 req/s");
  assert.equal(formatRps(12.34), "12.3 req/s");
});

test("telemetry freshness, rates, and WAF/app separation distinguish missing data from zero traffic", () => {
  const missing = deriveTelemetryFreshness(null, Date.parse("2026-12-19T18:00:20Z"));
  assert.equal(missing.status, "missing");
  assert.equal(missing.hasData, false);
  assert.equal(deriveRequestRates(null).totalIncoming, null);
  assert.equal(deriveAppRates(null).successRate, null);

  const nowMs = Date.parse("2026-12-19T18:00:20Z");
  const baseSummary = {
    window_start: "2026-12-19T17:59:15Z",
    window_end: "2026-12-19T18:00:15Z",
    window_seconds: 60,
    total_incoming_requests: 0,
    observed_requests: 0,
    request_rate_rps: 0,
    app_request_rate_rps: 0,
    waf_request_rate_rps: 0,
    app_requests: 0,
    app_success: 0,
    app_success_rate: null,
    app_4xx: 0,
    app_5xx: 0,
    app_error_rate: null,
    app_p95_ms: null,
    app_latency_n: 0,
    dependency_p95_ms: null,
    dependency_latency_n: 0,
    dependency_errors: 0,
    login_failures: 0,
    cart_added: 0,
    checkout_completed: 0,
    distinct_app_clients: 0,
    app_requests_with_client: 0,
    top_app_client_requests: 0,
    waf_requests: 0,
    waf_allowed: 0,
    waf_blocked: 0,
    waf_terminated: 0,
    sample_n: 0,
    coverage: {
      collected_at: "2026-12-19T18:00:16Z",
      app: { truncated: false },
      waf: { truncated: false },
    },
  };

  const freshZero = deriveTelemetryFreshness(
    {
      freshness: {
        status: "fresh",
        collected_at: "2026-12-19T18:00:16Z",
        observation_end: "2026-12-19T18:00:15Z",
        age_seconds: 4,
        lag_seconds: 1,
        window_seconds: 60,
        stale_threshold_seconds: 45,
        has_data: true,
      },
      summary: baseSummary,
      minutes: [],
    },
    nowMs
  );
  assert.equal(freshZero.status, "fresh");
  assert.equal(freshZero.hasData, true);
  assert.equal(deriveRequestRates({ summary: baseSummary, minutes: [] }).totalIncoming, 0);
  assert.equal(deriveAppRates(baseSummary).successRate, null);

  const staleLegacy = deriveTelemetryFreshness(
    {
      summary: {
        ...baseSummary,
        window_start: "2026-12-19T17:56:00Z",
        window_end: "2026-12-19T17:58:00Z",
        coverage: {
          collected_at: "2026-12-19T17:59:00Z",
          app: { truncated: false },
          waf: { truncated: false },
        },
      },
      minutes: [],
    },
    nowMs
  );
  assert.equal(staleLegacy.status, "stale");
  assert.ok((staleLegacy.windowAgeSeconds ?? 0) > 100);

  const partial = deriveTelemetryFreshness(
    {
      freshness: {
        status: "partial",
        collected_at: "2026-12-19T18:00:16Z",
        observation_end: "2026-12-19T18:00:15Z",
        age_seconds: 4,
        lag_seconds: 1,
        window_seconds: 60,
        stale_threshold_seconds: 45,
        has_data: true,
      },
      summary: baseSummary,
      minutes: [],
    },
    nowMs
  );
  assert.equal(partial.label, "PARTIAL");
  assert.equal(partial.status, "delayed");

  const activeRates = deriveRequestRates({
    summary: {
      ...baseSummary,
      total_incoming_requests: 42,
      observed_requests: 40,
      request_rate_rps: 0.7,
      app_request_rate_rps: 0.5,
      waf_request_rate_rps: 0.7,
      app_requests: 30,
      waf_requests: 42,
    },
    minutes: [],
  });
  assert.equal(activeRates.totalIncoming, 42);
  assert.equal(activeRates.incomingIsDeduplicatedUnion, true);
  assert.equal(activeRates.incomingRateRps, 0.7);
  assert.equal(activeRates.appRateRps, 0.5);
  assert.equal(activeRates.wafRateRps, 0.7);

  const explicitApp = deriveAppRates({
    ...baseSummary,
    app_requests: 30,
    app_success: 24,
    app_success_rate: 0.8,
    app_4xx: 6,
    app_5xx: 0,
    app_error_rate: 0,
    waf_blocked: 10,
    waf_terminated: 10,
  });
  assert.equal(explicitApp.successLabel, "HTTP 2xx Success");
  assert.equal(explicitApp.successRate, 0.8);
  assert.equal(explicitApp.wafBlocked, 10);

  const legacyApp = deriveAppRates({
    ...baseSummary,
    app_requests: 20,
    app_success: undefined,
    app_success_rate: undefined,
    app_4xx: 4,
    app_5xx: 1,
    app_error_rate: 0.05,
    waf_blocked: undefined,
    waf_terminated: 3,
  });
  assert.equal(legacyApp.successLabel, "Non-4xx/5xx (est.)");
  assert.equal(legacyApp.successCount, 15);
  assert.equal(legacyApp.successRate, 0.75);
  assert.equal(legacyApp.wafBlocked, 3);
});

test("operator API client parses additive telemetry metadata, handles 429 throttling, and honors AbortSignal", async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const accessToken = makeJwt({
    sub: "22222222-2222-4222-8222-222222222222",
    token_use: "access",
    "cognito:groups": ["operators"],
    exp: nowSec + 900,
  });

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (init?.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    if (url.endsWith("/health")) {
      return new Response(
        JSON.stringify({
          ok: true,
          paused: false,
          live_apply_enabled: false,
          simulation_fault_enabled: false,
          watcher: { status: "healthy", interval_seconds: 15, last_success_at: "2026-12-19T18:00:15Z" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.endsWith("/workloads/frosty-finds/metrics")) {
      return new Response(
        JSON.stringify({
          telemetry: {
            summary: {
              window_start: "2026-12-19T17:59:15Z",
              window_end: "2026-12-19T18:00:15Z",
              app_requests: 10,
              app_4xx: 0,
              app_5xx: 0,
              app_error_rate: 0,
              app_p95_ms: 30,
              app_latency_n: 10,
              dependency_p95_ms: 15,
              dependency_latency_n: 8,
              dependency_errors: 0,
              login_failures: 0,
              cart_added: 0,
              checkout_completed: 0,
              distinct_app_clients: 2,
              app_requests_with_client: 10,
              top_app_client_requests: 5,
              waf_requests: 12,
              waf_allowed: 10,
              waf_blocked: 2,
              waf_terminated: 2,
              observed_requests: 12,
              sample_n: 10,
              coverage: { collected_at: "2026-12-19T18:00:16Z" },
            },
            minutes: [],
          },
          watcher: {
            status: "healthy",
            interval_seconds: 15,
            observation_window_seconds: 60,
            baseline_window_minutes: 5,
            baseline_minutes_collected: 5,
            baseline_frozen: false,
            last_success_at: "2026-12-19T18:00:15Z",
            last_decision: "normal",
          },
          current_incident: {
            incident_id: "inc-live-1",
            primary_type: "bot_flood",
            severity: "medium",
            state: "PENDING_APPROVAL",
          },
          active_mitigation: {
            incident_id: "inc-live-1",
            type: "waf_rate_limit",
            route_group: "login",
            state: "RESOLVED",
            rule_owner: "frostwatch_dynamic",
          },
          paused: false,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.endsWith("/incidents")) {
      return new Response(JSON.stringify({ incidents: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: "throttled", message: "Too many requests" }), {
      status: 429,
      headers: { "Content-Type": "application/json", "Retry-After": "9" },
    });
  }) as typeof fetch;

  try {
    const snap = await fetchLiveOperatorSnapshot({
      baseUrl: "https://api.example.invalid/operator",
      workloadId: "frosty-finds",
      bearerToken: accessToken,
    });
    assert.equal(snap.watcher?.interval_seconds, 15);
    assert.equal(snap.watcher?.baseline_minutes_collected, 5);
    assert.equal(snap.currentIncident?.incident_id, "inc-live-1");
    assert.equal(snap.activeMitigation?.rule_owner, "frostwatch_dynamic");

    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      () =>
        fetchLiveOperatorSnapshot({
          baseUrl: "https://api.example.invalid/operator",
          workloadId: "frosty-finds",
          bearerToken: accessToken,
          signal: controller.signal,
        }),
      (err: unknown) => err instanceof DOMException && err.name === "AbortError"
    );

    await assert.rejects(
      () =>
        submitOperatorDecision({
          baseUrl: "https://api.example.invalid/operator",
          incidentId: "inc-live-1",
          proposalDigest: "b".repeat(64),
          decision: "reject",
          bearerToken: accessToken,
        }),
      (err: unknown) =>
        err instanceof OperatorApiError &&
        err.isThrottled &&
        err.status === 429 &&
        err.retryAfterSeconds === 9
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});
