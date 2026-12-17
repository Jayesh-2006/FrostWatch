"""Read-only verification probes registered against the owned workload."""
from datetime import datetime, timezone
import json
from time import sleep
from urllib.error import URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener

from botocore.exceptions import BotoCoreError, ClientError

from frostwatch.sandbox import CacheProbe


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def cache_probe(client, function_arn, workload):
    try:
        response = client.invoke(FunctionName=function_arn, Payload=b'{"frostwatch_probe":"cache"}')
        payload = response["Payload"]
        with payload:
            result = json.load(payload)
        if response.get("FunctionError") or result["workload_id"] != workload.workload_id:
            return None
        return CacheProbe(workload.workload_id, workload.fallback_capability, "owned_workload",
                          datetime.fromisoformat(result["checked_at"]),
                          datetime.fromtimestamp(result["snapshot_epoch"], timezone.utc)
                          if result["snapshot_epoch"] is not None else None,
                          result["max_age_seconds"], result["served"] is True, result["read_ms"])
    except (BotoCoreError, ClientError, KeyError, TypeError, ValueError, OverflowError):
        return None


def shopper_probes(base_url, workload):
    url = base_url.rstrip("/") + workload.routes["catalog"]
    client = build_opener(NoRedirect)
    successful = 0
    for attempt in range(3):
        if attempt:
            sleep(.35)
        try:
            with client.open(Request(url, headers={"Accept": "application/json"}), timeout=2.5) as response:
                payload = json.loads(response.read(65536))
                successful += response.status == 200 and isinstance(payload.get("products"), list) and bool(payload["products"])
        except (URLError, OSError, AttributeError, ValueError):
            continue
    return {"shopper_probes": 3, "successful_shopper_probes": successful}
