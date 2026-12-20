import hashlib
import hmac
from ipaddress import ip_address
import json
import math
import re
from statistics import median
from collections import Counter, defaultdict
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from typing import Literal, Protocol

from frostwatch.rate_scope import matched_rate_scope
from frostwatch.workload import Workload


METHODS = {"GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS", "HEAD"}
MAX_LOG_ROWS = 2000
Source = Literal["app", "waf"]


@dataclass(frozen=True)
class Window:
    start: datetime
    end: datetime

    def __post_init__(self):
        seconds = (self.end - self.start).total_seconds()
        if (self.start.utcoffset() != timedelta(0) or self.end.utcoffset() != timedelta(0)
                or any(value.microsecond for value in (self.start, self.end))
                or not 60 <= seconds <= 900 or seconds % 60):
            raise ValueError("Use a UTC window of 1–15 minutes with second-precision bounds.")


@dataclass(frozen=True)
class RequestEvent:
    workload_id: str
    request_id: str | None
    timestamp: datetime
    route_group: str
    method: str
    source: Source
    schema_version: int = 1
    gateway_request_id: str | None = None
    status: int | None = None
    latency_ms: float | None = None
    dependency_latency_ms: float | None = None
    dependency_error: bool = False
    client_id: str | None = None
    session_id: str | None = None
    login_success: bool | None = None
    cart_added: bool = False
    checkout_completed: bool = False
    degraded_mode: bool = False
    cache_age_seconds: float | None = None
    waf_disposition: str | None = None
    edge_time: datetime | None = None
    edge_rate_key: str | None = None
    rate_scope: str | None = None  # transient; empty string means evaluated, outside the rule
    terminating_rule: str | None = None
    counted_rules: tuple[str, ...] = ()
    path_pattern: str | None = None


@dataclass(frozen=True)
class Evidence:
    summary: dict
    minutes: list[dict]
    samples: dict[datetime, list[RequestEvent]]
    replay: tuple[RequestEvent, ...] | None = None


class EvidenceProvider(Protocol):
    def query(self, window: Window, workload: Workload) -> Evidence: ...


def parse_message(message: str) -> dict:
    try:
        value = json.loads(message)
    except (ValueError, TypeError):
        return {}
    if not isinstance(value, dict):
        return {}
    if isinstance(value.get("message"), (str, dict)) and "event_type" not in value:
        nested = value["message"]
        return nested if isinstance(nested, dict) else parse_message(nested)
    return value


def correlation_id(value) -> str | None:
    return value if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_+/=-]{8,80}", value) else None


def pseudonym(value) -> str | None:
    if not isinstance(value, str) or not 1 <= len(value) <= 128:
        return None
    return hashlib.sha256(value.encode()).hexdigest()[:24]


def number(value, *, ceiling=120_000) -> float | None:
    if type(value) in (int, float) and 0 <= value <= ceiling:
        return float(value)
    return None


def method_name(value) -> str:
    return value if isinstance(value, str) and value in METHODS else "UNKNOWN"


def normalize_app(record: dict, workload: Workload, *, fixture_path: str | None = None) -> RequestEvent | None:
    if (record.get("event_type") != "request" or record.get("schema_version") != 1
            or record.get("workload_id") != workload.workload_id):
        return None
    try:
        stamp = datetime.fromisoformat(record["timestamp"].replace("Z", "+00:00"))
        if stamp.utcoffset() != timedelta(0):
            return None
    except (KeyError, ValueError, AttributeError):
        return None
    status = record.get("status")
    if type(status) is not int or not 100 <= status <= 599:
        return None
    group = record.get("route_group")
    return RequestEvent(
        workload.workload_id, correlation_id(record.get("request_id")), stamp,
        group if isinstance(group, str) and group in workload.routes else "unknown",
        method_name(record.get("method")), "app", gateway_request_id=correlation_id(record.get("gateway_request_id")),
        status=status, latency_ms=number(record.get("latency_ms")),
        dependency_latency_ms=number(record.get("dependency_latency_ms")),
        dependency_error=record.get("dependency_error") is True,
        client_id=pseudonym(record.get("client_id")), session_id=pseudonym(record.get("session_id")),
        login_success=record.get("login_success") if type(record.get("login_success")) is bool else None,
        cart_added=record.get("cart_added") is True, checkout_completed=record.get("checkout_completed") is True,
        degraded_mode=record.get("degraded_mode") is True,
        cache_age_seconds=number(record.get("cache_age_seconds"), ceiling=604_800),
        rate_scope=matched_rate_scope(workload, method_name(record.get("method")), fixture_path)
        if fixture_path is not None else None,
    )


def normalize_waf(record: dict, workload: Workload, stage: str = "",
                  replay_secret: bytes | None = None) -> RequestEvent | None:
    http = record.get("httpRequest")
    action, raw_stamp = record.get("action"), record.get("timestamp")
    if (not isinstance(http, dict) or action not in ("ALLOW", "BLOCK", "CAPTCHA", "CHALLENGE")
            or type(raw_stamp) is not int or not 0 <= raw_stamp <= 4_102_444_800_000):
        return None
    uri = http.get("uri")
    method = http.get("httpMethod")
    if not isinstance(uri, str) or not uri.startswith("/") or not isinstance(method, str) or not method:
        return None
    path = uri
    if stage and path.startswith(f"/{stage}/"):
        path = path[len(stage) + 1:]
    request_id = correlation_id(http.get("requestId"))
    replay_key = None
    if replay_secret and isinstance(http.get("clientIp"), str):
        try:
            replay_key = hmac.digest(replay_secret, ip_address(http["clientIp"]).packed, "sha256").hex()
        except ValueError:
            pass
    def rule_id(value):
        return value if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value) else None

    counts = record.get("nonTerminatingMatchingRules", [])
    counted = tuple(sorted({name for item in counts if isinstance(item, dict) and item.get("action") == "COUNT"
                            if (name := rule_id(item.get("ruleId"))) })) if isinstance(counts, list) else ()
    group = workload.route_group(path)
    template = workload.routes.get(group, "unknown")
    if group == "catalog" and path != template and path.startswith(template + "/"):
        template += "/{id}"
    return RequestEvent(
        workload.workload_id, request_id, datetime.fromtimestamp(raw_stamp / 1000, timezone.utc),
        group, method_name(http.get("httpMethod")), "waf",
        gateway_request_id=request_id, waf_disposition=action, edge_rate_key=replay_key,
        rate_scope=matched_rate_scope(workload, method, uri, stage) if replay_secret else None,
        terminating_rule=rule_id(record.get("terminatingRuleId")), counted_rules=counted, path_pattern=template,
    )


def percentile95(values: list[float]) -> float | None:
    return sorted(values)[math.ceil(len(values) * 0.95) - 1] if values else None


def deduplicate(rows: list[RequestEvent]) -> list[RequestEvent]:
    seen = set()
    result = []
    for row in rows:
        key = row.gateway_request_id or row.request_id
        if key is None or key not in seen:
            result.append(row)
        if key is not None:
            seen.add(key)
    return result


def summarize(app: list[RequestEvent], edge: list[RequestEvent]) -> dict:
    latency = [row.latency_ms for row in app if row.latency_ms is not None]
    dependency = [row.dependency_latency_ms for row in app if row.dependency_latency_ms is not None]
    dispositions = Counter(row.waf_disposition for row in edge)
    status = Counter(row.status for row in app)
    clients = Counter(row.client_id for row in app if row.client_id)
    sessions = defaultdict(list)
    seconds = Counter(row.timestamp.second for row in app)
    for row in app:
        if identity := row.session_id or row.client_id:
            sessions[identity].append(row.timestamp)
    intervals_by_client = {}
    for identity, stamps in sessions.items():
        ordered = sorted(stamps)
        intervals_by_client[identity] = [(right - left).total_seconds() for left, right in zip(ordered, ordered[1:])]
    intervals = [gap for gaps in intervals_by_client.values() for gap in gaps]
    rapid_repeat_requests = sum(len(gaps) + 1 for gaps in intervals_by_client.values()
                                if len(gaps) >= 7 and median(gaps) <= 6)
    failures = sum(count for code, count in status.items() if code >= 500)
    app_errors = sum(count for code, count in status.items() if code >= 400)
    success = sum(count for code, count in status.items() if 200 <= code < 300)
    return {
        "app_requests": len(app), "app_4xx": app_errors - failures, "app_5xx": failures,
        "app_success": success, "app_success_rate": success / len(app) if app else None,
        "app_4xx_rate": (app_errors - failures) / len(app) if app else None,
        "app_5xx_rate": failures / len(app) if app else None,
        "app_p50_ms": median(latency) if latency else None,
        "app_error_rate": round(failures / len(app), 6) if app else None,
        "app_p95_ms": percentile95(latency), "app_latency_n": len(latency),
        "dependency_p95_ms": percentile95(dependency), "dependency_latency_n": len(dependency),
        "dependency_errors": sum(row.dependency_error for row in app),
        "login_failures": sum(row.login_success is False for row in app),
        "login_outcomes": sum(row.login_success is not None for row in app),
        "median_session_interval_s": round(median(intervals), 3) if intervals else None,
        "session_interval_n": len(intervals),
        "peak_second_requests": max(seconds.values(), default=0),
        "rapid_repeat_requests": rapid_repeat_requests,
        "cart_added": sum(row.cart_added for row in app),
        "checkout_completed": sum(row.checkout_completed for row in app),
        "distinct_app_clients": len(clients), "app_requests_with_client": sum(clients.values()),
        "top_app_client_requests": max(clients.values(), default=0),
        "top_two_app_client_requests": sum(count for _, count in clients.most_common(2)),
        "waf_requests": len(edge), "waf_allowed": dispositions["ALLOW"],
        "waf_blocked": dispositions["BLOCK"],
        "waf_terminated": len(edge) - dispositions["ALLOW"],
    }


def replay_history_error(evidence: Evidence) -> str | None:
    coverage = evidence.summary["coverage"]
    if any(coverage.get(source, {}).get(key) for source in ("app", "waf")
           for key in ("truncated", "malformed")):
        return "source_truncated_or_malformed"
    if evidence.replay is None:
        return "complete_replay_unavailable"
    if (coverage.get("source") not in {"owned_cloudwatch", "offline_fixture"}
            or coverage.get("app", {}).get("truncated") is not False
            or (coverage.get("source") == "owned_cloudwatch"
                and coverage.get("waf", {}).get("truncated") is not False)):
        return "source_completeness_unavailable"
    start = datetime.fromisoformat(evidence.minutes[0]["start"])
    counts = Counter(start + timedelta(minutes=(row.timestamp - start).total_seconds() // 60)
                     for row in evidence.replay)
    expected = {datetime.fromisoformat(minute["start"]): minute["observed_requests"] for minute in evidence.minutes}
    if (len(evidence.replay) > 2 * MAX_LOG_ROWS
            or len(evidence.replay) != evidence.summary["observed_requests"]
            or any(counts.pop(stamp, 0) != count for stamp, count in expected.items()) or counts):
        return "incomplete_timestamp_history"
    return None


def rate_history_error(evidence: Evidence) -> str | None:
    if error := replay_history_error(evidence):
        return error
    coverage = evidence.summary["coverage"]
    synthetic = coverage.get("source") == "offline_fixture"
    if not synthetic and (coverage.get("source") != "owned_cloudwatch"
                          or coverage.get("rate_key_source") != "waf_observed_ip"):
        return "rate_identity_unavailable"
    if len(evidence.minutes) < 2 or (not synthetic and (
            coverage.get("waf_unjoined_allows") != 0 or coverage.get("app_without_waf_match") != 0
            or coverage.get("app_waf_scope_mismatches") != 0 or evidence.summary.get("waf_terminated") != 0)):
        return "incomplete_timestamp_or_identity_history"
    if any(row.rate_scope not in ("", row.route_group)
           or (not synthetic and (row.gateway_request_id is None or row.edge_time is None))
           or (row.rate_scope and not (row.client_id if synthetic else row.edge_rate_key))
           for row in evidence.replay if row.source == "app"):
        return "incomplete_rate_scope_or_identity_history"
    return None


def aggregate(window: Window, workload: Workload, app_rows: list[RequestEvent],
              waf_rows: list[RequestEvent], coverage: dict, *, retain_replay: bool = False) -> Evidence:
    app = deduplicate([row for row in app_rows if window.start <= row.timestamp < window.end])
    edge = deduplicate([row for row in waf_rows if window.start <= row.timestamp < window.end])
    edges = {row.gateway_request_id: row for row in edge if row.gateway_request_id}
    linked = {
        key for row in app if (key := row.gateway_request_id or row.request_id) in edges
    }
    mismatches = sum(
        row.route_group != edges[key].route_group or row.method != edges[key].method
        for row in app if (key := row.gateway_request_id or row.request_id) in edges
    )
    app = [replace(row, waf_disposition=edges[key].waf_disposition,
                   edge_time=edges[key].timestamp,
                   edge_rate_key=edges[key].edge_rate_key if row.route_group == edges[key].route_group else None,
                   rate_scope=edges[key].rate_scope,
                   path_pattern=edges[key].path_pattern if row.route_group == edges[key].route_group else None)
           if (key := row.gateway_request_id or row.request_id) in edges else row for row in app]
    edge_only = [row for row in edge if row.waf_disposition != "ALLOW" and row.gateway_request_id not in linked]
    # Allowed edge records do not prove that the application received the request.
    population = app + edge_only
    by_minute = defaultdict(list)
    edge_minute = defaultdict(list)
    def bucket(stamp):
        return window.start + timedelta(minutes=(stamp - window.start).total_seconds() // 60)

    for row in population:
        by_minute[bucket(row.timestamp)].append(row)
    for row in edge:
        edge_minute[bucket(row.timestamp)].append(row)

    samples, minutes = {}, []
    each = window.start
    while each < window.end:
        rows = by_minute[each]
        ranked = sorted(rows, key=lambda row: hashlib.sha256(
            f"{row.timestamp.isoformat()}:{row.request_id}".encode(),
        ).digest())
        samples[each] = ranked[:workload.sample_limit_per_minute]
        minute_app = [row for row in rows if row.source == "app"]
        minute_edge = edge_minute[each]
        routes = set(row.route_group for row in minute_app + minute_edge)
        failed_login_clients = {row.client_id for row in minute_app if row.login_success is False and row.client_id}
        route_metrics = {}
        for group in sorted(routes):
            route_app = [row for row in minute_app if row.route_group == group]
            route_metrics[group] = {
                **summarize(route_app, [row for row in minute_edge if row.route_group == group]),
                "requests_from_failed_login_clients": sum(row.client_id in failed_login_clients for row in route_app),
            }
        minutes.append({
            "start": each.isoformat(), "end": (each + timedelta(minutes=1)).isoformat(),
            **summarize(minute_app, minute_edge),
            "observed_requests": len(rows), "sample_n": len(samples[each]),
            "app_without_waf_match": sum(row.waf_disposition is None for row in minute_app),
            "waf_unjoined_allows": sum(row.waf_disposition == "ALLOW" and row.gateway_request_id not in linked for row in minute_edge),
            "waf_unjoined_application_allows": sum(row.waf_disposition == "ALLOW" and row.method != "OPTIONS"
                                                    and row.gateway_request_id not in linked for row in minute_edge),
            "app_waf_scope_mismatches": sum(row.route_group != edges[key].route_group or row.method != edges[key].method
                                            for row in minute_app if (key := row.gateway_request_id or row.request_id) in edges),
            "routes": route_metrics,
        })
        each += timedelta(minutes=1)

    replay = tuple(population) if (retain_replay and len(app_rows) <= MAX_LOG_ROWS
                                   and len(waf_rows) <= MAX_LOG_ROWS
                                   and not any(coverage.get(source, {}).get(key) for source in ("app", "waf")
                                               for key in ("truncated", "malformed"))) else None
    seconds = int((window.end - window.start).total_seconds())
    incoming = len(app) + len(edge) - len(linked)
    route_metrics = {group: summarize([row for row in app if row.route_group == group],
                                      [row for row in edge if row.route_group == group])
                     for group in sorted({row.route_group for row in app + edge})}
    def endpoint(row):
        return row.route_group, row.method, row.path_pattern or workload.routes.get(row.route_group, "unknown")

    endpoints = []
    for group, method, template in sorted({endpoint(row) for row in app + edge}):
        metrics = summarize([row for row in app if endpoint(row) == (group, method, template)],
                            [row for row in edge if endpoint(row) == (group, method, template)])
        endpoints.append({"route_group": group, "method": method, "path_pattern": template,
                          **{key: metrics[key] for key in ("app_requests", "waf_requests", "waf_allowed", "waf_blocked",
                              "app_success", "app_4xx", "app_5xx", "app_p95_ms")}})
    evidence = Evidence({
        "window_start": window.start.isoformat(), "window_end": window.end.isoformat(),
        **summarize(app, edge), "observed_requests": len(population),
        "window_seconds": seconds, "total_incoming_requests": incoming,
        "request_rate_rps": incoming / seconds, "app_request_rate_rps": len(app) / seconds,
        "waf_request_rate_rps": len(edge) / seconds, "routes": route_metrics, "endpoint_breakdown": endpoints,
        "sample_n": sum(len(rows) for rows in samples.values()),
        "coverage": {**coverage, "joined_app_waf": sum(row.waf_disposition is not None for row in app),
                     "app_without_waf_match": sum(row.waf_disposition is None for row in app),
                     "app_waf_scope_mismatches": mismatches,
                     "waf_without_app_match": len(edge) - len(linked),
                     "waf_unjoined_allows": sum(row.waf_disposition == "ALLOW" and row.gateway_request_id not in linked
                                                for row in edge),
                     "app_missing_request_id": sum(row.request_id is None for row in app),
                     "waf_missing_request_id": sum(row.request_id is None for row in edge),
                     "late_events_possible": True},
    }, minutes, samples, replay)
    history_error = replay_history_error(evidence)
    rate_error = rate_history_error(evidence)
    evidence.summary["coverage"]["replay"] = {
        "complete": history_error is None, "reason": history_error,
        "rate_complete": rate_error is None, "rate_reason": rate_error,
        "retained_events": len(replay) if replay is not None else 0,
        "limit": 2 * MAX_LOG_ROWS,
    }
    return evidence
