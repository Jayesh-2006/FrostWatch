import json
from dataclasses import dataclass
from pathlib import Path


EXAMPLE = Path(__file__).resolve().parents[1] / "config/workload.example.json"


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

    @classmethod
    def load(cls, path: Path = EXAMPLE) -> "Workload":
        return cls(**json.loads(path.read_text(encoding="utf-8")))

    def route_group(self, path: str) -> str:
        for group, prefix in self.routes.items():
            if path == prefix or path.startswith(prefix + "/"):
                return group
        return "unknown"
