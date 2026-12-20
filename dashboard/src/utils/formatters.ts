import type {
  IncidentPrimaryType,
  IncidentRecord,
  IncidentSeverity,
  IncidentState,
  RouteMetricsSummary,
  SandboxCacheEstimate,
  SandboxRateEstimate,
  TelemetryCapture,
  TelemetrySummary,
  WatcherEvaluationEntry,
} from "../types/frostwatch";

export function formatUtcTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toISOString().replace("T", " ").slice(0, 19) + "Z";
}

export function formatUtcMinute(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toISOString().slice(11, 16) + "Z";
}

export function formatNumber(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

export function formatMs(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return `${value.toFixed(1)} ms`;
}

export function formatPercent(fraction: number | null | undefined, digits = 1): string {
  if (fraction === null || fraction === undefined || Number.isNaN(fraction)) return "—";
  return `${(fraction * 100).toFixed(digits)}%`;
}

export function formatSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return "—";
  return `${seconds.toFixed(2)}s`;
}

export function formatRemainingUntil(iso: string | null | undefined, nowMs = Date.now()): {
  expired: boolean;
  label: string;
} {
  if (!iso) return { expired: false, label: "—" };
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return { expired: false, label: iso };
  const diffSec = Math.floor((target - nowMs) / 1000);
  if (diffSec <= 0) {
    return { expired: true, label: "Expired" };
  }
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return {
    expired: false,
    label: mins > 0 ? `${mins}m ${secs}s remaining` : `${secs}s remaining`,
  };
}

export function formatDelta(
  current: number | null | undefined,
  baseline: number | null | undefined,
  unit: "count" | "ms" | "pct" | "s" = "count"
): { label: string; direction: "up" | "down" | "flat" | "na" } {
  if (
    current === null ||
    current === undefined ||
    baseline === null ||
    baseline === undefined ||
    Number.isNaN(current) ||
    Number.isNaN(baseline)
  ) {
    return { label: "—", direction: "na" };
  }
  const diff = current - baseline;
  if (Math.abs(diff) < 1e-6) {
    return { label: "0", direction: "flat" };
  }
  const sign = diff > 0 ? "+" : "";
  const direction = diff > 0 ? "up" : "down";
  if (unit === "pct") {
    return { label: `${sign}${(diff * 100).toFixed(1)} pp`, direction };
  }
  if (unit === "ms") {
    return { label: `${sign}${diff.toFixed(1)} ms`, direction };
  }
  if (unit === "s") {
    return { label: `${sign}${diff.toFixed(2)}s`, direction };
  }
  if (baseline > 0) {
    const ratio = current / baseline;
    if (ratio >= 1.5 || ratio <= 0.67) {
      return { label: `${sign}${diff.toFixed(0)} (${ratio.toFixed(1)}×)`, direction };
    }
  }
  return { label: `${sign}${diff.toFixed(0)}`, direction };
}

export function isRateEstimate(
  estimate: SandboxRateEstimate | SandboxCacheEstimate | null | undefined
): estimate is SandboxRateEstimate {
  return Boolean(estimate && "suspicious_proxy_n" in estimate);
}

export function isCacheEstimate(
  estimate: SandboxRateEstimate | SandboxCacheEstimate | null | undefined
): estimate is SandboxCacheEstimate {
  return Boolean(estimate && "catalog_read_sample_n" in estimate);
}

export function labelIncidentType(kind: IncidentPrimaryType | string | undefined): string {
  switch (kind) {
    case "bot_flood":
      return "Bot Flood";
    case "scraping":
      return "Catalog Scraping";
    case "slow_database":
      return "Slow Dependency";
    case "genuine_surge":
      return "Genuine Surge";
    case "mixed":
      return "Mixed Traffic";
    case "unknown":
      return "Unknown / Ambiguous";
    case "normal":
      return "Normal Baseline";
    default:
      return kind || "Unknown";
  }
}

export function labelActionType(kind: string): string {
  switch (kind) {
    case "observe":
      return "Observe Only";
    case "waf_rate_limit":
      return "WAF Rate Limit";
    case "enable_cached_reads":
      return "Enable Cached Reads";
    default:
      return kind;
  }
}

export function severityClasses(severity: IncidentSeverity): string {
  switch (severity) {
    case "high":
      return "border-red-200 bg-red-50 text-red-800";
    case "medium":
      return "border-amber-200 bg-amber-50 text-amber-800";
    case "low":
      return "border-slate-200 bg-slate-100 text-slate-700";
  }
}

export function stateClasses(state: IncidentState | string): string {
  switch (state) {
    case "PLANNED":
    case "PENDING_APPROVAL":
      return "border-amber-300 bg-amber-50 text-amber-900";
    case "OBSERVED":
      return "border-sky-200 bg-sky-50 text-sky-900";
    case "RESOLVED":
      return "border-emerald-200 bg-emerald-50 text-emerald-900";
    case "ROLLED_BACK":
      return "border-indigo-200 bg-indigo-50 text-indigo-900";
    case "NEEDS_REVIEW":
      return "border-red-400 bg-red-100 text-red-950 font-bold";
    case "FAILED":
    case "REJECTED":
      return "border-red-200 bg-red-50 text-red-900";
    case "EXPIRED":
      return "border-stone-300 bg-stone-100 text-stone-700";
    case "APPLYING":
    case "VERIFYING":
    case "VALIDATING":
    case "ROLLING_BACK":
      return "border-indigo-200 bg-indigo-50 text-indigo-900";
    default:
      return "border-slate-200 bg-slate-100 text-slate-700";
  }
}

export function formatAgeSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return "—";
  const rounded = Math.max(0, Math.round(seconds));
  if (rounded < 60) return `${rounded}s`;
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export interface DerivedFreshness {
  status: "fresh" | "delayed" | "stale" | "missing";
  label: string;
  ageSeconds: number | null;
  windowAgeSeconds: number | null;
  observationDelaySeconds: number | null;
  settlingBufferSeconds: number;
  lagSeconds: number | null;
  thresholdSeconds: number;
  hasData: boolean;
  detail: string;
}

export const DEFAULT_STALE_THRESHOLD_SECONDS = 45;
export const DEFAULT_DELAYED_THRESHOLD_SECONDS = 25;

export function deriveTelemetryFreshness(
  telemetry: TelemetryCapture | null,
  nowMs = Date.now()
): DerivedFreshness {
  if (!telemetry) {
    return {
      status: "missing",
      label: "AWAITING DATA",
      ageSeconds: null,
      windowAgeSeconds: null,
      observationDelaySeconds: null,
      settlingBufferSeconds: 0,
      lagSeconds: null,
      thresholdSeconds: DEFAULT_STALE_THRESHOLD_SECONDS,
      hasData: false,
      detail: "No telemetry capture persisted yet (missing != zero traffic).",
    };
  }

  const backend = telemetry.freshness;
  const collectedIso = backend?.collected_at ?? telemetry.summary.coverage?.collected_at ?? null;
  const windowEndIso = backend?.observation_end ?? telemetry.summary.window_end ?? telemetry.window?.end ?? null;
  const collectedMs = collectedIso ? Date.parse(collectedIso) : NaN;
  const windowEndMs = windowEndIso ? Date.parse(windowEndIso) : NaN;
  const settlingBufferSeconds =
    typeof backend?.settling_buffer_seconds === "number" && backend.settling_buffer_seconds > 0
      ? backend.settling_buffer_seconds
      : 0;
  const thresholdSeconds =
    typeof backend?.stale_threshold_seconds === "number" && backend.stale_threshold_seconds > 0
      ? backend.stale_threshold_seconds
      : DEFAULT_STALE_THRESHOLD_SECONDS + settlingBufferSeconds;

  const ageSeconds = !Number.isNaN(collectedMs)
    ? Math.max(0, (nowMs - collectedMs) / 1000)
    : typeof backend?.age_seconds === "number"
      ? backend.age_seconds
      : null;

  const windowAgeSeconds = !Number.isNaN(windowEndMs)
    ? Math.max(0, (nowMs - windowEndMs) / 1000)
    : null;

  const observationDelaySeconds = !Number.isNaN(collectedMs) && !Number.isNaN(windowEndMs)
    ? Math.max(0, (collectedMs - windowEndMs) / 1000)
    : null;
  const lagSeconds = typeof backend?.lag_seconds === "number" ? backend.lag_seconds : null;

  const appTruncated = Boolean(telemetry.summary.coverage?.app?.truncated);
  const wafTruncated = Boolean(telemetry.summary.coverage?.waf?.truncated);
  const sourceUnavailable =
    telemetry.summary.coverage?.app?.available === false ||
    telemetry.summary.coverage?.waf?.available === false;
  const hasData = backend ? backend.has_data : true;

  if (backend?.status === "missing" || (!hasData && backend?.status !== "partial" && backend?.status !== "delayed" && backend?.status !== "stale")) {
    return {
      status: "missing",
      label: "MISSING",
      ageSeconds,
      windowAgeSeconds,
      observationDelaySeconds,
      settlingBufferSeconds,
      lagSeconds,
      thresholdSeconds,
      hasData: false,
      detail: "Backend reported missing telemetry for the current window (not zero traffic).",
    };
  }

  let status: "fresh" | "delayed" | "stale";
  let label: string;
  const effectiveAge = windowAgeSeconds ?? ageSeconds;
  // Settled observations are intentionally behind wall-clock time. A healthy
  // response can be delayed by Watcher alignment as well as the settling buffer.
  const refreshAge = settlingBufferSeconds > 0
    ? ageSeconds ?? (windowAgeSeconds === null ? null : Math.max(0, windowAgeSeconds - settlingBufferSeconds))
    : effectiveAge;
  if (
    backend?.status === "stale" ||
    (effectiveAge !== null && effectiveAge > thresholdSeconds)
  ) {
    status = "stale";
    label = "STALE";
  } else if (backend?.status === "partial" || appTruncated || wafTruncated) {
    status = "delayed";
    label = "PARTIAL";
  } else if (
    backend?.status === "delayed" ||
    sourceUnavailable ||
    (refreshAge !== null && refreshAge > Math.min(DEFAULT_DELAYED_THRESHOLD_SECONDS, thresholdSeconds))
  ) {
    status = "delayed";
    label = "DELAYED";
  } else {
    status = "fresh";
    label = backend?.idle_confirmed === true && hasData ? "IDLE · 0 requests" : "FRESH";
  }

  const parts: string[] = [];
  if (ageSeconds !== null) parts.push(`collected ${formatAgeSeconds(ageSeconds)} ago`);
  if (lagSeconds !== null) parts.push(`log ingestion lag ${formatAgeSeconds(lagSeconds)}`);
  if (backend?.coverage_state === "pending_ingestion") parts.push("awaiting matching logs");
  else if (backend?.coverage_state === "pending_idle_confirmation") parts.push("awaiting idle confirmation");
  else if (backend?.status === "partial") parts.push("incomplete source coverage");
  if (appTruncated || wafTruncated) parts.push("truncated source");
  if (sourceUnavailable) parts.push("partial source unavailable");

  return {
    status,
    label,
    ageSeconds,
    windowAgeSeconds,
    observationDelaySeconds,
    settlingBufferSeconds,
    lagSeconds,
    thresholdSeconds,
    hasData,
    detail: parts.length > 0 ? parts.join(" · ") : "Freshness metadata unavailable.",
  };
}

export interface DerivedRequestRates {
  totalIncoming: number | null;
  incomingIsDeduplicatedUnion: boolean;
  windowSeconds: number | null;
  incomingRateRps: number | null;
  appRateRps: number | null;
  wafRateRps: number | null;
  derivedFromWindow: boolean;
}

export function deriveRequestRates(telemetry: TelemetryCapture | null): DerivedRequestRates {
  if (!telemetry) {
    return {
      totalIncoming: null,
      incomingIsDeduplicatedUnion: false,
      windowSeconds: null,
      incomingRateRps: null,
      appRateRps: null,
      wafRateRps: null,
      derivedFromWindow: false,
    };
  }

  const summary = telemetry.summary;
  const startMs = Date.parse(summary.window_start || telemetry.window?.start || "");
  const endMs = Date.parse(summary.window_end || telemetry.window?.end || "");
  const computedWindowSeconds =
    !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs
      ? (endMs - startMs) / 1000
      : null;

  const windowSeconds =
    typeof summary.window_seconds === "number" && summary.window_seconds > 0
      ? summary.window_seconds
      : computedWindowSeconds;

  const hasBackendIncoming = typeof summary.total_incoming_requests === "number";
  const totalIncoming = hasBackendIncoming
    ? summary.total_incoming_requests ?? null
    : typeof summary.observed_requests === "number"
      ? summary.observed_requests
      : null;

  const hasBackendRates =
    summary.request_rate_rps !== undefined ||
    summary.app_request_rate_rps !== undefined ||
    summary.waf_request_rate_rps !== undefined;

  const rateFor = (count: number | null | undefined): number | null => {
    if (telemetry.freshness?.has_data === false || count === null || count === undefined || !windowSeconds || windowSeconds <= 0) {
      return null;
    }
    return count / windowSeconds;
  };

  return {
    totalIncoming,
    incomingIsDeduplicatedUnion: hasBackendIncoming,
    windowSeconds,
    incomingRateRps:
      summary.request_rate_rps !== undefined
        ? summary.request_rate_rps
        : rateFor(totalIncoming),
    appRateRps:
      summary.app_request_rate_rps !== undefined
        ? summary.app_request_rate_rps
        : rateFor(summary.app_requests),
    wafRateRps:
      summary.waf_request_rate_rps !== undefined
        ? summary.waf_request_rate_rps
        : rateFor(summary.waf_requests),
    derivedFromWindow: !hasBackendRates && windowSeconds !== null,
  };
}

export interface DerivedAppRates {
  successCount: number | null;
  successRate: number | null;
  successLabel: string;
  client4xxRate: number | null;
  error5xxRate: number | null;
  wafBlocked: number | null;
}

export function deriveAppRates(
  summary: Pick<
    TelemetrySummary & RouteMetricsSummary,
    | "app_requests"
    | "app_success"
    | "app_success_rate"
    | "app_4xx"
    | "app_4xx_rate"
    | "app_5xx"
    | "app_5xx_rate"
    | "app_error_rate"
    | "waf_blocked"
    | "waf_terminated"
  > | null
): DerivedAppRates {
  if (!summary) {
    return {
      successCount: null,
      successRate: null,
      successLabel: "Success Rate",
      client4xxRate: null,
      error5xxRate: null,
      wafBlocked: null,
    };
  }

  const total = summary.app_requests;
  const hasExplicitSuccess = typeof summary.app_success === "number";
  const nonErrorCount =
    total >= summary.app_4xx + summary.app_5xx ? total - summary.app_4xx - summary.app_5xx : null;

  const successCount = hasExplicitSuccess ? summary.app_success ?? null : nonErrorCount;
  const successRate =
    summary.app_success_rate !== undefined
      ? summary.app_success_rate
      : total > 0 && successCount !== null
        ? successCount / total
        : null;

  const client4xxRate =
    summary.app_4xx_rate !== undefined
      ? summary.app_4xx_rate
      : total > 0
        ? summary.app_4xx / total
        : null;

  const error5xxRate =
    summary.app_5xx_rate !== undefined
      ? summary.app_5xx_rate
      : summary.app_error_rate !== undefined
        ? summary.app_error_rate
        : total > 0
          ? summary.app_5xx / total
          : null;

  return {
    successCount,
    successRate,
    successLabel: hasExplicitSuccess ? "HTTP 2xx Success" : "Non-4xx/5xx (est.)",
    client4xxRate,
    error5xxRate,
    wafBlocked:
      typeof summary.waf_blocked === "number" ? summary.waf_blocked : summary.waf_terminated,
  };
}

export function formatRps(rps: number | null | undefined): string {
  if (rps === null || rps === undefined || Number.isNaN(rps)) return "—";
  if (rps === 0) return "0.00 req/s";
  return rps < 10 ? `${rps.toFixed(2)} req/s` : `${rps.toFixed(1)} req/s`;
}

export type SnowLevel = {
  level: "Clear" | "Flurry" | "Snowstorm" | "Whiteout";
  detail: string;
  badgeClass: string;
};

export function deriveSnowLevel(entries: WatcherEvaluationEntry[]): SnowLevel {
  const incidents = entries
    .map((e) => e.incident)
    .filter((i): i is IncidentRecord => i !== null);

  if (incidents.length === 0) {
    return {
      level: "Clear",
      detail: "No active anomalies in current evaluation set",
      badgeClass: "border-emerald-200 bg-emerald-50 text-emerald-900",
    };
  }

  if (incidents.some((i) => i.state === "NEEDS_REVIEW")) {
    return {
      level: "Whiteout",
      detail: "One or more incidents escalated to NEEDS_REVIEW",
      badgeClass: "border-red-300 bg-red-100 text-red-950",
    };
  }

  const actionable = incidents.filter((i) =>
    ["PLANNED", "PENDING_APPROVAL", "APPLYING", "VERIFYING", "ROLLING_BACK"].includes(i.state) ||
    i.severity === "high"
  );
  const threats = incidents.filter((i) =>
    ["bot_flood", "scraping", "slow_database", "mixed"].includes(i.primary_type)
  );

  if (actionable.length >= 2 && threats.some((i) => i.severity === "high")) {
    return {
      level: "Snowstorm",
      detail: `${threats.length} threat/degradation findings (${actionable.length} high-severity or active)`,
      badgeClass: "border-red-200 bg-red-50 text-red-900",
    };
  }

  return {
    level: "Flurry",
    detail: `${incidents.length} anomaly evaluations recorded`,
    badgeClass: "border-amber-200 bg-amber-50 text-amber-900",
  };
}
