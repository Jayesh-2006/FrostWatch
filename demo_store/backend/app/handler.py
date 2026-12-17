"""AWS Lambda proxy integration entrypoint for Frosty Finds."""

from __future__ import annotations

import base64
import json
import re
import time
from typing import Any
from urllib.parse import unquote
import uuid

from .config import Settings
from .models import BadRequestError, NotFoundError, RequestResult, StoreError
from .repository import DynamoDBRepository, LocalSQLiteRepository, StoreRepository
from .service import StoreService
from .telemetry import emit_request_telemetry, sanitize_client_id

_REQUEST_ID_PATTERN = re.compile(r"^[A-Za-z0-9_+./:=-]{1,128}$")

_DEFAULT_SERVICE: StoreService | None = None


def create_repository(settings: Settings) -> StoreRepository:
    if settings.storage_backend == "dynamodb":
        return DynamoDBRepository(
            app_table_name=settings.app_table_name,
            app_config_table_name=settings.app_config_table_name,
            region_name=settings.aws_region,
            endpoint_url=settings.dynamodb_endpoint_url,
        )
    return LocalSQLiteRepository(settings.local_db_path)


def create_service(settings: Settings | None = None, repo: StoreRepository | None = None) -> StoreService:
    resolved_settings = settings or Settings.from_env()
    resolved_repo = repo or create_repository(resolved_settings)
    return StoreService(resolved_settings, resolved_repo)


def get_default_service() -> StoreService:
    global _DEFAULT_SERVICE
    if _DEFAULT_SERVICE is None:
        _DEFAULT_SERVICE = create_service()
    return _DEFAULT_SERVICE


def reset_default_service() -> None:
    """Clear singleton service instance (primarily for test isolation)."""
    global _DEFAULT_SERVICE
    _DEFAULT_SERVICE = None


def _normalize_headers(event: dict[str, Any]) -> dict[str, str]:
    headers: dict[str, str] = {}
    raw_headers = event.get("headers") or {}
    for key, val in raw_headers.items():
        if val is not None:
            headers[str(key).lower()] = str(val)
    multi = event.get("multiValueHeaders") or {}
    for key, values in multi.items():
        if values and str(key).lower() not in headers:
            headers[str(key).lower()] = str(values[0])
    return headers


def _extract_method_and_path(event: dict[str, Any]) -> tuple[str, str]:
    req_ctx = event.get("requestContext") or {}
    http_v2 = req_ctx.get("http") or {}
    method = str(event.get("httpMethod") or http_v2.get("method") or "GET").upper()
    raw_path = str(event.get("path") or event.get("rawPath") or "/")

    stage = req_ctx.get("stage")
    resource = str(event.get("resource") or "")
    if stage and stage != "$default" and not resource.startswith(f"/{stage}"):
        prefix = f"/{stage}"
        if raw_path == prefix:
            raw_path = "/"
        elif raw_path.startswith(prefix + "/"):
            raw_path = raw_path[len(prefix) :]

    if not raw_path.startswith("/"):
        raw_path = "/" + raw_path
    if len(raw_path) > 1 and raw_path.endswith("/"):
        raw_path = raw_path.rstrip("/")
    return method, raw_path


def _extract_query_params(event: dict[str, Any]) -> dict[str, str]:
    raw_params = event.get("queryStringParameters") or {}
    return {str(k): str(v) for k, v in raw_params.items() if v is not None}


def _parse_json_body(event: dict[str, Any]) -> dict[str, Any]:
    raw_body = event.get("body")
    if raw_body is None or raw_body == "":
        return {}
    if isinstance(raw_body, dict):
        return raw_body
    if event.get("isBase64Encoded"):
        try:
            raw_body = base64.b64decode(raw_body).decode("utf-8")
        except Exception as exc:
            raise BadRequestError("Invalid base64 request body") from exc
    try:
        parsed = json.loads(raw_body)
    except Exception as exc:
        raise BadRequestError("Request body must be valid JSON") from exc
    if parsed is None:
        return {}
    if not isinstance(parsed, dict):
        raise BadRequestError("Request JSON body must be an object")
    return parsed


def _resolve_gateway_request_id(event: dict[str, Any], context: Any) -> str | None:
    req_ctx = event.get("requestContext") or {}
    apigw_id = str(req_ctx.get("extendedRequestId") or req_ctx.get("requestId") or "").strip()
    if apigw_id and _REQUEST_ID_PATTERN.match(apigw_id):
        return apigw_id
    aws_req_id = str(getattr(context, "aws_request_id", "") or "").strip()
    if aws_req_id and _REQUEST_ID_PATTERN.match(aws_req_id):
        return aws_req_id
    return None


def _resolve_request_id(headers: dict[str, str], gateway_request_id: str | None) -> str:
    header_id = headers.get("x-request-id", "").strip()
    if header_id and _REQUEST_ID_PATTERN.match(header_id):
        return header_id
    if gateway_request_id:
        return gateway_request_id
    return str(uuid.uuid4())


def _cors_headers(origin: str | None, allowed_origins: tuple[str, ...]) -> dict[str, str]:
    headers = {
        "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type,Authorization,X-Request-Id,X-Demo-Client-ID,X-Dev-Control-Token",
        "Access-Control-Expose-Headers": "X-Request-Id",
    }
    if "*" in allowed_origins:
        headers["Access-Control-Allow-Origin"] = "*"
        return headers
    normalized_origin = origin.strip().rstrip("/") if origin else ""
    if normalized_origin and normalized_origin in allowed_origins:
        headers["Access-Control-Allow-Origin"] = normalized_origin
        headers["Vary"] = "Origin"
    return headers


def _classify_route_group(path: str) -> str:
    if path == "/health":
        return "health"
    if path == "/login":
        return "login"
    if path == "/products" or path.startswith("/products/"):
        return "catalog"
    if path == "/cart" or path.startswith("/cart/"):
        return "cart"
    if path == "/checkout":
        return "checkout"
    if path == "/_dev/config":
        return "dev_config"
    return "unknown"


def handle_api_event(
    event: dict[str, Any],
    context: Any = None,
    *,
    service: StoreService | None = None,
) -> dict[str, Any]:
    """Process an API Gateway REST/HTTP proxy event using the provided StoreService."""
    svc = service or get_default_service()
    headers = _normalize_headers(event)
    method, path = _extract_method_and_path(event)
    gateway_request_id = _resolve_gateway_request_id(event, context)
    request_id = _resolve_request_id(headers, gateway_request_id)
    cors = _cors_headers(headers.get("origin"), svc.settings.cors_allowed_origins)

    if method == "OPTIONS":
        return {
            "statusCode": 204,
            "headers": {
                **cors,
                "X-Request-Id": request_id,
            },
            "body": "",
        }

    req_start = time.perf_counter()
    route_group = _classify_route_group(path)
    client_id = sanitize_client_id(
        headers.get("x-demo-client-id"),
        allowed=svc.settings.allow_demo_client_id_header,
    )

    result: RequestResult | None = None
    status_code = 500
    response_body: dict[str, Any] = {}
    dependency_latency_ms: float | None = None
    dependency_error = False
    session_id: str | None = None
    login_success: bool | None = None
    cart_added = False
    checkout_completed = False
    degraded_mode = False
    cache_age_seconds: float | None = None

    try:
        query_params = _extract_query_params(event)

        if method == "GET" and path == "/health":
            result = svc.health()
        elif method == "GET" and path == "/products":
            result = svc.list_products(
                request_id=request_id,
                category=query_params.get("category"),
                query=query_params.get("q"),
            )
        elif method == "GET" and path.startswith("/products/") and path.count("/") == 2:
            product_id = unquote(path.split("/", 2)[2])
            result = svc.get_product(request_id=request_id, product_id=product_id)
        elif method == "POST" and path == "/login":
            result = svc.login(body=_parse_json_body(event))
        elif method == "GET" and path == "/cart":
            result = svc.get_cart(headers=headers)
        elif method == "POST" and path == "/cart":
            result = svc.update_cart(
                request_id=request_id,
                headers=headers,
                body=_parse_json_body(event),
            )
        elif method == "DELETE" and path == "/cart":
            result = svc.remove_cart_item(headers=headers, product_id=None)
        elif method == "DELETE" and path.startswith("/cart/") and path.count("/") == 2:
            product_id = unquote(path.split("/", 2)[2])
            result = svc.remove_cart_item(headers=headers, product_id=product_id)
        elif method == "POST" and path == "/checkout":
            result = svc.checkout(
                request_id=request_id,
                headers=headers,
                body=_parse_json_body(event),
            )
        elif method == "GET" and path == "/_dev/config":
            result = svc.dev_get_config(headers=headers)
        elif method == "PUT" and path == "/_dev/config":
            result = svc.dev_update_config(headers=headers, body=_parse_json_body(event))
        else:
            raise NotFoundError(f"Route {method} {path} not found", error_code="route_not_found")

        status_code = result.status_code
        response_body = dict(result.body)
        if status_code >= 400 and "request_id" not in response_body:
            response_body["request_id"] = request_id

        route_group = result.route_group
        dependency_latency_ms = result.dependency_latency_ms
        dependency_error = result.dependency_error
        session_id = result.session_id
        login_success = result.login_success
        cart_added = result.cart_added
        checkout_completed = result.checkout_completed
        degraded_mode = result.degraded_mode
        cache_age_seconds = result.cache_age_seconds

    except StoreError as exc:
        status_code = exc.status_code
        dependency_error = exc.dependency_error
        if exc.dependency_latency_ms is not None:
            dependency_latency_ms = exc.dependency_latency_ms
        if exc.session_id is not None:
            session_id = exc.session_id
        response_body = {
            "error": exc.error_code,
            "message": exc.message,
            "request_id": request_id,
        }
        if route_group == "login":
            login_success = False
        try:
            degraded_mode = svc.get_runtime_config().degraded_mode
        except Exception:
            degraded_mode = False
    except Exception:
        status_code = 500
        dependency_error = False
        response_body = {
            "error": "internal_error",
            "message": "An unexpected internal error occurred",
            "request_id": request_id,
        }
    finally:
        total_ms = (time.perf_counter() - req_start) * 1000.0
        emit_request_telemetry(
            workload_id=svc.settings.workload_id,
            request_id=request_id,
            gateway_request_id=gateway_request_id,
            route_group=route_group,
            method=method,
            status=status_code,
            latency_ms=total_ms,
            dependency_latency_ms=dependency_latency_ms,
            dependency_error=dependency_error,
            client_id=client_id,
            session_id=session_id,
            login_success=login_success,
            cart_added=cart_added,
            checkout_completed=checkout_completed,
            degraded_mode=degraded_mode,
            cache_age_seconds=cache_age_seconds,
        )

    return {
        "statusCode": status_code,
        "headers": {
            **cors,
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Request-Id": request_id,
        },
        "body": json.dumps(response_body, separators=(",", ":")),
    }


def lambda_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    """AWS Lambda proxy handler entrypoint (app.handler.lambda_handler)."""
    return handle_api_event(event, context)
