from dataclasses import dataclass
from uuid import NAMESPACE_URL, uuid5
from datetime import datetime, timedelta
from statistics import median
from typing import TypedDict

from frostwatch.telemetry import Evidence, Window
from frostwatch.workload import DetectionThresholds, Workload

ROLES = ("login", "catalog")


class MetricBlock(TypedDict):
    current: dict[str, int | float | None]
    baseline: dict[str, int | float | None]


class EvidenceBlock(TypedDict):
    id: str
    metrics: MetricBlock


def ratio(n, d):
    return round(n / d, 3) if d else None


def features(row: dict, total: int) -> dict:
    count = row.get("app_requests", 0)
    clients = row.get("app_requests_with_client", 0)
    return {
        "requests": count,
        "share_of_app": ratio(count, total),
        "peak_requests_in_one_second": row.get("peak_second_requests"),
        "app_p95_ms": row.get("app_p95_ms"),
        "app_latency_n": row.get("app_latency_n", 0),
        "dependency_p95_ms": row.get("dependency_p95_ms"),
        "dependency_latency_n": row.get("dependency_latency_n", 0),
        "dependency_errors": row.get("dependency_errors", 0),
        "error_5xx_rate": row.get("app_error_rate"),
        "login_failures": row.get("login_failures", 0),
        "login_failure_rate": ratio(row.get("login_failures", 0), row.get("login_outcomes", 0)),
        "login_outcomes": row.get("login_outcomes"),
        "distinct_clients": row.get("distinct_app_clients", 0),
        "client_coverage": ratio(clients, count),
        "top_client_share": ratio(row.get("top_app_client_requests", 0), clients),
        "top_two_client_share": ratio(row.get("top_two_app_client_requests", 0), clients)
        if "top_two_app_client_requests" in row else None,
        "rapid_repeat_requests": row.get("rapid_repeat_requests"),
        "median_session_interval_s": row.get("median_session_interval_s"),
        "session_interval_n": row.get("session_interval_n"),
        "requests_from_failed_login_clients": row.get("requests_from_failed_login_clients"),
        "cart_adds": row.get("cart_added", 0),
        "checkouts": row.get("checkout_completed", 0),
        "waf_requests": row.get("waf_requests", 0),
        "waf_terminated": row.get("waf_terminated", 0),
    }


def evidence_blocks(minutes: list[dict]) -> list[EvidenceBlock]:
    def extract(row, role):
        return features(row if role == "traffic" else row["routes"].get(role, {}), row["app_requests"])

    blocks = []
    for role in ("traffic", *ROLES):
        history = [extract(row, role) for row in minutes[:-1]]
        current = extract(minutes[-1], role)
        baseline = {}
        for key in current:
            available = [row[key] for row in history if row[key] is not None]
            baseline[key] = median(available) if len(available) >= 3 else None
        blocks.append({"id": role, "metrics": {"current": current, "baseline": baseline}})
    return blocks


def detect(blocks: list[EvidenceBlock], thresholds: DetectionThresholds = DetectionThresholds()) -> tuple[list[str], list[str]]:
    traffic, login, catalog = [block["metrics"] for block in blocks]
    now, before = traffic["current"], traffic["baseline"]
    catalog_now, catalog_before = catalog["current"], catalog["baseline"]
    login_now = login["current"]
    signals, hypotheses = [], []
    if now["requests"] >= max(thresholds.surge_multiplier * before["requests"],
                              before["requests"] + thresholds.minimum_requests):
        signals.append("request_surge")
    if now["requests"] <= before["requests"] * thresholds.drop_fraction:
        signals.append("request_drop")
    if (now["app_latency_n"] >= thresholds.min_latency_samples and now["app_p95_ms"] is not None
            and before["app_p95_ms"] is not None
            and now["app_p95_ms"] >= max(thresholds.latency_multiplier * before["app_p95_ms"],
                                         before["app_p95_ms"] + thresholds.app_latency_delta_ms)):
        signals.append("app_latency")
    if (now["requests"] >= thresholds.min_latency_samples
            and (now["error_5xx_rate"] or 0) >= (before["error_5xx_rate"] or 0) + thresholds.error_rate_increase):
        signals.append("app_errors")
    if now["waf_terminated"] >= max(5, before["waf_terminated"] + 5):
        signals.append("edge_terminations")
    if (login_now["login_failures"] >= thresholds.login_failure_count
            and (login_now["login_failure_rate"] or 0) >= thresholds.login_failure_rate
            and login_now["login_failures"] >= login["baseline"]["login_failures"] + thresholds.login_failure_count):
        signals.append("login_failures")
        hypotheses.append("bot_flood")
    concentrated = (catalog_now["top_client_share"] or 0) >= max(
        thresholds.catalog_top_share, (catalog_before["top_client_share"] or 0) + .1)
    rapid_repeat_increase = (catalog_now["rapid_repeat_requests"] or 0) >= max(
        thresholds.repeat_increase, (catalog_before["rapid_repeat_requests"] or 0) + thresholds.repeat_increase)
    overlap = ratio(catalog_now["requests_from_failed_login_clients"] or 0, catalog_now["requests"])
    if (catalog_now["requests"] >= max(thresholds.catalog_min_requests, thresholds.catalog_multiplier * catalog_before["requests"])
            and (catalog_now["client_coverage"] or 0) >= thresholds.client_coverage
            and (concentrated or rapid_repeat_increase or ("login_failures" in signals and (overlap or 0) >= .4))):
        signals.append("catalog_concentration")
        hypotheses.append("scraping")
    if (catalog_now["dependency_latency_n"] >= thresholds.min_latency_samples and catalog_now["dependency_p95_ms"] is not None
            and catalog_before["dependency_latency_n"] >= thresholds.min_latency_samples
            and catalog_before["dependency_p95_ms"] is not None
            and catalog_now["dependency_p95_ms"] >= max(thresholds.latency_multiplier * catalog_before["dependency_p95_ms"],
                                                        catalog_before["dependency_p95_ms"] + thresholds.dependency_latency_delta_ms)):
        signals.append("catalog_dependency_latency")
        hypotheses.append("slow_database")
    if (signals == ["request_surge"] and (now["client_coverage"] or 0) >= thresholds.client_coverage
            and now["distinct_clients"] >= 2 * max(1, before["distinct_clients"])
            and (now["top_client_share"] or 1) <= .25):
        hypotheses.append("genuine_surge")
    return signals, hypotheses


@dataclass
class Assessment:
    decision: str
    state: dict
    blocks: list[EvidenceBlock]
    signals: list[str]
    hypotheses: list[str]
    baseline: list[dict]
    episode_end: str | None = None


def incident_id_for(workload_id: str, end: str) -> str:
    return str(uuid5(NAMESPACE_URL, f"frostwatch/{workload_id}/{end}"))


def observation_profile(blocks, signals, hypotheses):
    """Compare aggregate behavior without retaining client identifiers or payloads."""
    mechanisms = sorted(hypotheses or signals)
    metrics = {block["id"]: block["metrics"]["current"] for block in blocks}
    shape = {}
    for mechanism, role in (("bot_flood", "login"), ("scraping", "catalog")):
        if mechanism in mechanisms:
            row = metrics.get(role, {})
            for field in ("share_of_app", "top_two_client_share", "login_failure_rate"):
                if row.get(field) is not None:
                    shape[f"{role}.{field}"] = row[field]
    return {"mechanisms": mechanisms, "shape": shape}


def same_episode(previous, current):
    # A newly emerging mechanism is independent even if another one continues.
    if not set(current["mechanisms"]).issubset(previous["mechanisms"]):
        return False
    # A large change in two independent behavioral measurements can distinguish
    # a new attack of the same mechanism; mere volume fluctuations cannot.
    comparable = previous["shape"].keys() & current["shape"].keys()
    return sum(abs(previous["shape"][key] - current["shape"][key]) >= .35
               for key in comparable) < 2


def latest_observation(assessment, window, *, settled):
    return {"window": {"start": (window.end - timedelta(minutes=1)).isoformat(),
                       "end": window.end.isoformat()},
            "signals": assessment.signals, "hypotheses": assessment.hypotheses,
            "profile": observation_profile(assessment.blocks, assessment.signals, assessment.hypotheses),
            "evidence": assessment.blocks, "settled": settled}


def incomplete_minute(row):
    # API Gateway can answer OPTIONS without invoking the application. Keep
    # those edge events in traffic counts, but do not require an app join.
    return bool(row.get("app_without_waf_match") or row.get("app_waf_scope_mismatches")
                or row.get("waf_unjoined_application_allows", row.get("waf_unjoined_allows")))


def warmup_candidate(row, thresholds):
    catalog = row.get("routes", {}).get("catalog", {})
    concentration = ratio(catalog.get("top_app_client_requests", 0), catalog.get("app_requests_with_client", 0)) or 0
    concentrated_repeats = (catalog.get("app_requests", 0) >= thresholds.catalog_min_requests
                            and concentration >= thresholds.catalog_top_share
                            and catalog.get("rapid_repeat_requests", 0) >= thresholds.repeat_increase)
    return (row["app_requests"] >= thresholds.minimum_requests and not row.get("waf_terminated")
            and row.get("login_failures", 0) < thresholds.login_failure_count
            and not concentrated_repeats and not incomplete_minute(row))


def assess_window(workload: Workload, evidence: Evidence, window: Window, previous: dict, *,
                  cadence_seconds=60, freeze_baseline=False) -> Assessment:
    """Advance bounded healthy history and reserve investigations by detected mechanism."""
    thresholds = workload.detection
    end = window.end.isoformat()
    last = previous.get("window_end")
    state = dict(previous)
    assessment = Assessment("insufficient_evidence", state, [], [], [], [])
    if last and end <= last:
        assessment.decision = "duplicate" if end == last else "stale"
        return assessment
    if last and window.end - datetime.fromisoformat(last) > timedelta(seconds=workload.aggregate_ttl_seconds):
        # A long collection outage requires a fresh warm-up rather than an
        # indefinitely stale healthy baseline or cooldown.
        previous = {}
        last = None
        state.clear()

    consecutive = last == (window.end - timedelta(seconds=cadence_seconds)).isoformat()
    state.update(window_end=end, signal_streaks={}, anomaly_streak=0, recovery_streak=0)
    if last and not consecutive:
        state["recovering"] = True

    expected = [((window.start + timedelta(minutes=index)).isoformat(),
                 (window.start + timedelta(minutes=index + 1)).isoformat())
                for index in range(workload.window_minutes + 1)]
    coverage = evidence.summary["coverage"]
    if (window.end - window.start != timedelta(minutes=workload.window_minutes + 1)
            or [(row["start"], row["end"]) for row in evidence.minutes] != expected
            or any(coverage.get(source, {}).get(key) for source in ("app", "waf")
                   for key in ("truncated", "malformed"))):
        state["recovering"] = True
        state.pop("pending_healthy_minute", None)
        return assessment

    healthy = previous.get("healthy_minutes", [])
    current = evidence.minutes[-1]
    if cadence_seconds < 60:
        # Exclude any historical bucket overlapping the rolling observation.
        healthy = [row for row in healthy if row["end"] <= current["start"]][-workload.window_minutes:]
        pending = previous.get("pending_healthy_minute")
        if freeze_baseline:
            state.pop("pending_healthy_minute", None)
        elif pending and pending["end"] <= current["start"]:
            healthy = [*healthy, pending][-workload.window_minutes:]
            state.pop("pending_healthy_minute", None)
        cutoff = (window.end - timedelta(seconds=workload.aggregate_ttl_seconds)).isoformat()
        healthy = [row for row in healthy if row["end"] >= cutoff]
        state["healthy_minutes"] = healthy if len(healthy) == workload.window_minutes else []
    if len(healthy) != workload.window_minutes:
        candidates = evidence.minutes[:-1]
        if cadence_seconds < 60:
            # Warm from non-overlapping, sufficiently populated observations;
            # reject historical login abuse, edge blocks and concentrated activity.
            if freeze_baseline:
                return assessment
            # Only settled historical buckets can contribute. Retain sparse
            # valid candidates across quiet periods, without requiring five
            # contiguous populated minutes or counting overlapping buckets.
            cutoff = max((window.end - timedelta(seconds=workload.aggregate_ttl_seconds)).isoformat(),
                         previous.get("last_anomaly_end", ""))
            candidates = sorted([*healthy, *previous.get("warmup_minutes", []), *candidates], key=lambda row: row["start"])
            warm = []
            for row in candidates:
                if (row["start"] >= cutoff and row["end"] <= current["start"]
                        and (not warm or row["start"] >= warm[-1]["end"])
                        and warmup_candidate(row, thresholds)):
                    warm.append(row)
            warm = warm[-workload.window_minutes:]
            if len(warm) == workload.window_minutes:
                # Leave-one-out checks validate every candidate against four
                # independent measurements before allowing any investigation.
                warm = [row for index, row in enumerate(warm)
                        if not detect(evidence_blocks([*[value for position, value in enumerate(warm)
                                                        if position != index], row]), thresholds)[0]]
            state["warmup_minutes"] = warm
            if len(warm) != workload.window_minutes:
                return assessment
            candidates = warm
            state.pop("warmup_minutes", None)
        elif any(row["app_requests"] < thresholds.minimum_requests for row in candidates):
            return assessment
        healthy = candidates
    state["healthy_minutes"] = healthy
    assessment.baseline = healthy
    assessment.blocks = evidence_blocks([*healthy, current])
    assessment.signals, assessment.hypotheses = detect(assessment.blocks, thresholds)
    if cadence_seconds < 60 and not current["app_requests"] and not current["waf_requests"]:
        # An empty rolling capture does not establish zero incoming traffic.
        assessment.signals = []
        assessment.hypotheses = []
        state["recovering"] = True
        state.pop("pending_healthy_minute", None)
        return assessment
    if cadence_seconds < 60 and incomplete_minute(current) and assessment.signals == ["request_drop"]:
        # The partial arrival of application logs cannot establish a drop.
        assessment.signals = []
        state["recovering"] = True
        state.pop("pending_healthy_minute", None)
        return assessment
    if not assessment.signals:
        if current["app_requests"] < thresholds.minimum_requests:
            state["recovering"] = True
            state.pop("pending_healthy_minute", None)
            return assessment
        if cadence_seconds < 60 and incomplete_minute(current):
            state["recovering"] = True
            state.pop("pending_healthy_minute", None)
            return assessment
        assessment.decision = "NORMAL"
        recovery = (previous.get("recovery_streak", 0) if consecutive else 0) + 1
        recovery_needed = thresholds.recovery_minutes * (60 // cadence_seconds)
        # A complete normal observation closes incident continuity immediately.
        # Baseline adaptation still requires the configured recovery streak.
        state["episodes"] = []
        if freeze_baseline:
            state["recovery_streak"] = recovery
            state["recovering"] = True
        elif not state.get("recovering") or recovery >= recovery_needed:
            if cadence_seconds == 60:
                state.update(healthy_minutes=[*healthy[1:], current], recovering=False)
            elif healthy[-1]["end"] <= current["start"] and not state.get("pending_healthy_minute"):
                state.update(pending_healthy_minute=current, recovering=False)
        else:
            state["recovery_streak"] = recovery
        return assessment

    prior_streaks = previous.get("signal_streaks", {}) if consecutive else {}
    state.pop("pending_healthy_minute", None)
    state["last_anomaly_end"] = end
    state.update(recovering=True, signal_streaks={signal: prior_streaks.get(signal, 0) + 1
                                                 for signal in assessment.signals},
                 anomaly_streak=(previous.get("anomaly_streak", 0) if consecutive else 0) + 1)
    profile = observation_profile(assessment.blocks, assessment.signals, assessment.hypotheses)
    # A bounded continuity gap bridges overlapping/late observations. It is not
    # a cooldown: unrelated evidence is eligible on the very next tick.
    cutoff = (window.end - timedelta(minutes=thresholds.recovery_minutes)).isoformat()
    episodes = [item.copy() for item in previous.get("episodes", []) if item["latest_end"] >= cutoff]
    matching = next((item for item in reversed(episodes) if same_episode(item["profile"], profile)), None)
    if matching:
        matching["latest_end"] = end
        assessment.episode_end = matching["opened_end"]
        assessment.decision = "EXISTING_INCIDENT_UPDATED"
    else:
        episodes.append({"opened_end": end, "latest_end": end, "profile": profile})
        assessment.episode_end = end
        assessment.decision = "NEW_ANOMALY"
    state["episodes"] = episodes[-8:]
    state.pop("last_investigated", None)
    return assessment
