from statistics import median
from typing import TypedDict

from frostwatch.telemetry import Evidence

BASELINE_MINUTES = 5
MIN_REQUESTS = 10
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


def baseline_ready(evidence: Evidence) -> bool:
    coverage = evidence.summary["coverage"]
    return (len(evidence.minutes) == BASELINE_MINUTES + 1
            and all(row["app_requests"] >= MIN_REQUESTS for row in evidence.minutes[:-1])
            and not any(coverage.get(source, {}).get("truncated") for source in ("app", "waf")))


def detect(blocks: list[EvidenceBlock]) -> tuple[list[str], list[str]]:
    traffic, login, catalog = [block["metrics"] for block in blocks]
    now, before = traffic["current"], traffic["baseline"]
    catalog_now, catalog_before = catalog["current"], catalog["baseline"]
    login_now = login["current"]
    signals, hypotheses = [], []
    if now["requests"] >= max(2 * before["requests"], before["requests"] + MIN_REQUESTS):
        signals.append("request_surge")
    if now["requests"] <= before["requests"] / 3:
        signals.append("request_drop")
    if (now["app_latency_n"] >= 5 and now["app_p95_ms"] is not None
            and before["app_p95_ms"] is not None
            and now["app_p95_ms"] >= max(2 * before["app_p95_ms"], before["app_p95_ms"] + 80)):
        signals.append("app_latency")
    if now["requests"] >= 5 and (now["error_5xx_rate"] or 0) >= (before["error_5xx_rate"] or 0) + .15:
        signals.append("app_errors")
    if now["waf_terminated"] >= max(5, before["waf_terminated"] + 5):
        signals.append("edge_terminations")
    if (login_now["login_failures"] >= 5 and (login_now["login_failure_rate"] or 0) >= .75
            and login_now["login_failures"] >= login["baseline"]["login_failures"] + 5):
        signals.append("login_failures")
        hypotheses.append("bot_flood")
    concentrated = (catalog_now["top_client_share"] or 0) >= max(
        .35, (catalog_before["top_client_share"] or 0) + .1)
    rapid_repeat_increase = (catalog_now["rapid_repeat_requests"] or 0) >= max(
        8, (catalog_before["rapid_repeat_requests"] or 0) + 8)
    overlap = ratio(catalog_now["requests_from_failed_login_clients"] or 0, catalog_now["requests"])
    if (catalog_now["requests"] >= max(12, 1.5 * catalog_before["requests"])
            and (catalog_now["client_coverage"] or 0) >= .8
            and (concentrated or rapid_repeat_increase or ("login_failures" in signals and (overlap or 0) >= .4))):
        signals.append("catalog_concentration")
        hypotheses.append("scraping")
    if (catalog_now["dependency_latency_n"] >= 5 and catalog_now["dependency_p95_ms"] is not None
            and catalog_before["dependency_latency_n"] >= 5 and catalog_before["dependency_p95_ms"] is not None
            and catalog_now["dependency_p95_ms"] >= max(2 * catalog_before["dependency_p95_ms"],
                                                        catalog_before["dependency_p95_ms"] + 100)):
        signals.append("catalog_dependency_latency")
        hypotheses.append("slow_database")
    if (signals == ["request_surge"] and (now["client_coverage"] or 0) >= .8
            and now["distinct_clients"] >= 2 * max(1, before["distinct_clients"])
            and (now["top_client_share"] or 1) <= .25):
        hypotheses.append("genuine_surge")
    return signals, hypotheses

