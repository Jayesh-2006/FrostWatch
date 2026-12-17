import type {
  IncidentPrimaryType,
  IncidentRecord,
  IncidentSeverity,
  IncidentState,
  SandboxCacheEstimate,
  SandboxRateEstimate,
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
