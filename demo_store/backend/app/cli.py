"""Operational CLI for seeding Frosty Finds and managing authorized runtime config."""

from __future__ import annotations

import argparse
import json
import sys

from .config import Settings
from .handler import create_repository
from .models import StoreError
from .seed_data import build_seed_products, build_seed_users


def _parse_bool_flag(raw: str) -> bool:
    norm = raw.strip().lower()
    if norm in {"true", "1", "yes", "on"}:
        return True
    if norm in {"false", "0", "no", "off"}:
        return False
    raise argparse.ArgumentTypeError(f"Expected boolean true/false, got: {raw}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Frosty Finds seed and config CLI")
    subparsers = parser.add_subparsers(dest="command", required=True)

    seed_cmd = subparsers.add_parser("seed", help="Seed synthetic catalog, users, cache snapshot, and config")
    seed_cmd.add_argument("--reset", action="store_true", help="Reset seeded products, cache, and config")

    cfg_get = subparsers.add_parser("get-config", help="Read current runtime config item")
    cfg_get.add_argument("--workload-id", default=None)

    cfg_set = subparsers.add_parser("set-config", help="Conditionally update fault_delay_ms and degraded_mode")
    cfg_set.add_argument("--workload-id", default=None)
    cfg_set.add_argument("--fault-delay-ms", type=int, default=None)
    cfg_set.add_argument("--degraded-mode", type=_parse_bool_flag, default=None)
    cfg_set.add_argument("--expected-version", type=int, default=None)

    args = parser.parse_args(argv)
    settings = Settings.from_env()
    repo = create_repository(settings)

    try:
        if args.command == "seed":
            counts = repo.seed(
                products=build_seed_products(),
                users=build_seed_users(),
                workload_id=settings.workload_id,
                reset=args.reset,
            )
            print(json.dumps({"ok": True, "storage": settings.storage_backend, "seeded": counts}))
            return 0

        if args.command == "get-config":
            wid = args.workload_id or settings.workload_id
            cfg = repo.get_config(wid)
            print(
                json.dumps(
                    {
                        "workload_id": cfg.workload_id,
                        "version": cfg.version,
                        "fault_delay_ms": cfg.fault_delay_ms,
                        "degraded_mode": cfg.degraded_mode,
                        "updated_at": cfg.updated_at,
                    }
                )
            )
            return 0

        if args.command == "set-config":
            wid = args.workload_id or settings.workload_id
            current = repo.get_config(wid)
            expected_version = args.expected_version if args.expected_version is not None else current.version
            delay_ms = args.fault_delay_ms if args.fault_delay_ms is not None else current.fault_delay_ms
            if delay_ms < 0 or delay_ms > settings.max_fault_delay_ms:
                raise ValueError(f"fault_delay_ms must be between 0 and {settings.max_fault_delay_ms}")
            degraded = args.degraded_mode if args.degraded_mode is not None else current.degraded_mode
            updated = repo.update_config(
                wid,
                expected_version=expected_version,
                fault_delay_ms=delay_ms,
                degraded_mode=degraded,
            )
            print(
                json.dumps(
                    {
                        "workload_id": updated.workload_id,
                        "version": updated.version,
                        "fault_delay_ms": updated.fault_delay_ms,
                        "degraded_mode": updated.degraded_mode,
                        "updated_at": updated.updated_at,
                    }
                )
            )
            return 0

    except (StoreError, ValueError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}), file=sys.stderr)
        return 1

    return 1


if __name__ == "__main__":
    sys.exit(main())
