import json
from dataclasses import dataclass, field
from pathlib import Path


EXAMPLE = Path(__file__).resolve().parents[1] / "config/workload.example.json"


@dataclass(frozen=True)
class DetectionThresholds:
    minimum_requests: int = 10
    surge_multiplier: float = 2
    drop_fraction: float = 1 / 3
    latency_multiplier: float = 2
    app_latency_delta_ms: int = 80
    dependency_latency_delta_ms: int = 100
    min_latency_samples: int = 5
    error_rate_increase: float = .15
    login_failure_count: int = 5
    login_failure_rate: float = .75
    catalog_min_requests: int = 12
    catalog_multiplier: float = 1.5
    catalog_top_share: float = .35
    client_coverage: float = .8
    repeat_increase: int = 8
    cooldown_minutes: int = 5
    recovery_minutes: int = 2

    def __post_init__(self):
        fractions = (self.drop_fraction, self.error_rate_increase, self.login_failure_rate,
                     self.catalog_top_share, self.client_coverage)
        counts = (self.minimum_requests, self.app_latency_delta_ms, self.dependency_latency_delta_ms,
                  self.min_latency_samples, self.login_failure_count, self.catalog_min_requests,
                  self.repeat_increase, self.cooldown_minutes, self.recovery_minutes)
        if (any(not 0 < value <= 1 for value in fractions)
                or any(type(value) is not int or value < 1 for value in counts)
                or min(self.surge_multiplier, self.latency_multiplier, self.catalog_multiplier) <= 1
                or not 2 <= self.recovery_minutes <= 10 or self.cooldown_minutes > 60):
            raise ValueError("Invalid detection thresholds.")


@dataclass(frozen=True)
class Workload:
    workload_id: str
    aws_region: str
    routes: dict[str, str]
    allowed_mitigation_scopes: list[str]
    fallback_capability: str
    window_minutes: int
    max_live_rps: int
    max_live_requests: int
    sample_limit_per_minute: int
    sample_ttl_seconds: int
    aggregate_ttl_seconds: int
    detection: DetectionThresholds = field(default_factory=DetectionThresholds)

    def __post_init__(self):
        if not 3 <= self.window_minutes <= 14:
            raise ValueError("Use 3–14 healthy baseline minutes.")

    @classmethod
    def load(cls, path: Path = EXAMPLE) -> "Workload":
        values = json.loads(path.read_text(encoding="utf-8"))
        values["detection"] = DetectionThresholds(**values.get("detection", {}))
        return cls(**values)

    def route_group(self, path: str) -> str:
        for group, prefix in self.routes.items():
            if path == prefix or path.startswith(prefix + "/"):
                return group
        return "unknown"
