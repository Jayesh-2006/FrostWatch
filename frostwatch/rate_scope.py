"""The registered scope shared by replay and the WAF adapter."""
from dataclasses import dataclass
import re

from frostwatch.workload import Workload


def change_path(workload: Workload, scope: str) -> str:
    path = workload.routes[scope]
    if not re.fullmatch(r"(?:/[A-Za-z0-9_-]+)+", path):
        raise ValueError("unsafe_registered_path")
    for group, other in workload.routes.items():
        if group != scope and (path == other or path.startswith(other + "/") or other.startswith(path + "/")):
            raise ValueError("overlapping_registered_routes")
    return path


@dataclass(frozen=True)
class RateScope:
    method: str
    paths: tuple[tuple[str, str], ...]

    def matches(self, method: str, path: str) -> bool:
        return method == self.method and any(
            path == value if position == "EXACTLY" else path.startswith(value)
            for position, value in self.paths
        )


def rate_scope(workload: Workload, scope: str, stage: str = "") -> RateScope:
    if scope not in ("login", "catalog") or scope not in workload.allowed_mitigation_scopes:
        raise ValueError("unsupported_rate_scope")
    path = change_path(workload, scope)
    paths = [path, f"/{stage}{path}"] if stage else [path]
    for group, other in workload.routes.items():
        if group != scope and any(p == other or p.startswith(other + "/") or other.startswith(p + "/")
                                  for p in paths):
            raise ValueError("stage_path_overlaps_another_route")
    matches = [("EXACTLY", p) for p in paths]
    if scope == "catalog":
        matches.extend(("STARTS_WITH", p + "/") for p in paths)
    return RateScope("POST" if scope == "login" else "GET", tuple(matches))


def matched_rate_scope(workload: Workload, method: str, path: str, stage: str = "") -> str | None:
    """Return a scope, an empty string for an evaluated non-match, or None for invalid registration."""
    try:
        matches = [scope for scope in ("login", "catalog")
                   if scope in workload.routes and scope in workload.allowed_mitigation_scopes
                   and rate_scope(workload, scope, stage).matches(method, path)]
    except ValueError:
        return None
    return matches[0] if len(matches) == 1 else ("" if not matches else None)
