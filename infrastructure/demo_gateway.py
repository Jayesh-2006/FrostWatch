"""AWS packaging adapter for gateway correlation on the demo's request logger."""

import json
import logging
from contextvars import ContextVar

from app.handler import lambda_handler


gateway_id = ContextVar("gateway_id", default=None)


class GatewayCorrelation(logging.Filter):
    def filter(self, record):
        request = gateway_id.get()
        if request:
            try:
                event = json.loads(record.getMessage())
            except ValueError:
                return True
            if isinstance(event, dict) and event.get("event_type") == "request":
                event["gateway_request_id"] = request
                record.msg = json.dumps(event, separators=(",", ":"))
                record.args = ()
        return True


logging.getLogger("frosty_finds.telemetry").addFilter(GatewayCorrelation())


def handler(event, context):
    request_context = event.get("requestContext") or {}
    token = gateway_id.set(request_context.get("extendedRequestId") or request_context.get("requestId"))
    try:
        return lambda_handler(event, context)
    finally:
        gateway_id.reset(token)
