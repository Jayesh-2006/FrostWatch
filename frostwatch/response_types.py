from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class Snapshot:
    binding: str
    target_version: str
    before: dict
    desired: dict


class MitigationTarget(Protocol):
    binding: str
    live_binding: str | None

    def snapshot(self, proposal: dict) -> Snapshot: ...
    def apply(self, snapshot: Snapshot) -> None: ...
    def present(self, snapshot: Snapshot) -> bool: ...
    def restore(self, snapshot: Snapshot) -> None: ...


class StaleTarget(ValueError):
    """The approved version changed before the target accepted a mutation."""
