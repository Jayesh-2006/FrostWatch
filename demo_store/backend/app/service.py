"""Core Frosty Finds application service implementing business & integration contracts."""

from __future__ import annotations

from datetime import timedelta
import hmac
import secrets
import threading
import time
from typing import Any

from .config import Settings
from .models import (
    BadRequestError,
    ConflictError,
    DependencyUnavailableError,
    ForbiddenError,
    NotFoundError,
    RequestResult,
    RuntimeConfig,
    SessionRecord,
    StoreError,
    UnauthorizedError,
    derive_session_id,
    generate_synthetic_token,
    hash_token,
    parse_iso_utc,
    utc_now,
    utc_now_iso,
    verify_password,
)
from .repository import StoreRepository
from .seed_data import build_seed_products, build_seed_users
from .telemetry import emit_dev_diagnostic


class StoreService:
    """Stateless-friendly business logic layer backed by StoreRepository."""

    def __init__(self, settings: Settings, repo: StoreRepository) -> None:
        self.settings = settings
        self.repo = repo
        self._cfg_lock = threading.Lock()
        self._cfg_cache: tuple[float, RuntimeConfig] | None = None

        if settings.storage_backend == "local" and settings.auto_seed_local:
            self.repo.seed(
                products=build_seed_products(),
                users=build_seed_users(),
                workload_id=settings.workload_id,
                reset=False,
            )

    def get_runtime_config(self, *, force_refresh: bool = False) -> RuntimeConfig:
        ttl = self.settings.config_cache_ttl_seconds
        now_mono = time.perf_counter()
        with self._cfg_lock:
            if not force_refresh and ttl > 0 and self._cfg_cache is not None:
                cached_at, cached_cfg = self._cfg_cache
                if (now_mono - cached_at) < ttl:
                    return cached_cfg

        cfg = self.repo.get_config(self.settings.workload_id)
        with self._cfg_lock:
            self._cfg_cache = (time.perf_counter(), cfg)
        return cfg

    def invalidate_config_cache(self) -> None:
        with self._cfg_lock:
            self._cfg_cache = None

    def _safe_runtime_config(self) -> RuntimeConfig:
        try:
            return self.get_runtime_config()
        except StoreError:
            return RuntimeConfig(workload_id=self.settings.workload_id)

    def _apply_catalog_fault_injection(
        self,
        *,
        cfg: RuntimeConfig,
        request_id: str,
        route_group: str,
        raw_db_ms: float,
        session_id: str | None = None,
    ) -> None:
        bounded_delay_ms = max(0, min(int(cfg.fault_delay_ms), self.settings.max_fault_delay_ms))
        if bounded_delay_ms <= 0:
            return

        effective_sleep_ms = min(bounded_delay_ms, self.settings.dependency_timeout_ms)
        time.sleep(effective_sleep_ms / 1000.0)
        emit_dev_diagnostic(
            enabled=self.settings.enable_dev_diagnostics,
            workload_id=self.settings.workload_id,
            request_id=request_id,
            route_group=route_group,
            raw_db_latency_ms=raw_db_ms,
            injected_delay_ms=effective_sleep_ms,
            fault_injected=True,
        )
        if bounded_delay_ms > self.settings.dependency_timeout_ms:
            raise DependencyUnavailableError(
                "Authoritative product repository timed out",
                error_code="dependency_timeout",
                dependency_latency_ms=raw_db_ms + effective_sleep_ms,
                session_id=session_id,
            )

    def _require_session(self, headers: dict[str, str]) -> SessionRecord:
        auth_header = headers.get("authorization", "").strip()
        if not auth_header.lower().startswith("bearer "):
            raise UnauthorizedError("Bearer session token required")
        raw_token = auth_header[7:].strip()
        if not raw_token:
            raise UnauthorizedError("Bearer session token required")

        token_digest = hash_token(raw_token)
        session = self.repo.get_session_by_token_digest(token_digest)
        if session is None:
            raise UnauthorizedError("Invalid or unrecognized session token")

        if parse_iso_utc(session.expires_at) <= utc_now():
            raise UnauthorizedError("Session token has expired", error_code="session_expired")
        return session

    @staticmethod
    def _filter_products(
        products: list[dict[str, Any]],
        *,
        category: str | None,
        query: str | None,
    ) -> list[dict[str, Any]]:
        filtered = products
        if category and category.strip().lower() not in {"", "all"}:
            target_cat = category.strip().lower()
            filtered = [p for p in filtered if str(p.get("category", "")).lower() == target_cat]
        if query and query.strip():
            needle = query.strip().lower()
            filtered = [
                p
                for p in filtered
                if needle in str(p.get("name", "")).lower()
                or needle in str(p.get("description", "")).lower()
                or needle in str(p.get("subtitle", "")).lower()
                or needle in str(p.get("category", "")).lower()
            ]
        return filtered

    def health(self) -> RequestResult:
        cfg = self._safe_runtime_config()
        return RequestResult(
            status_code=200,
            body={
                "ok": True,
                "workload_id": self.settings.workload_id,
                "degraded_mode": cfg.degraded_mode,
            },
            route_group="health",
            degraded_mode=cfg.degraded_mode,
        )

    def list_products(
        self,
        *,
        request_id: str,
        category: str | None = None,
        query: str | None = None,
    ) -> RequestResult:
        cfg = self.get_runtime_config()
        dep_start = time.perf_counter()

        if cfg.degraded_mode:
            snapshot = self.repo.get_catalog_snapshot()
            dep_ms = (time.perf_counter() - dep_start) * 1000.0
            if snapshot is None:
                raise DependencyUnavailableError(
                    "Catalog cache snapshot is unavailable",
                    error_code="catalog_cache_unavailable",
                    dependency_latency_ms=dep_ms,
                )
            items, cached_at_epoch = snapshot
            age_seconds = max(0.0, time.time() - cached_at_epoch)
            if age_seconds > self.settings.catalog_cache_max_age_seconds:
                raise DependencyUnavailableError(
                    "Catalog cache snapshot exceeded safe freshness window",
                    error_code="catalog_cache_expired",
                    dependency_latency_ms=dep_ms,
                )
            filtered = self._filter_products(items, category=category, query=query)
            return RequestResult(
                status_code=200,
                body={
                    "products": filtered,
                    "stale": True,
                    "cache_age_seconds": round(age_seconds, 1),
                },
                route_group="catalog",
                dependency_latency_ms=dep_ms,
                degraded_mode=True,
                cache_age_seconds=round(age_seconds, 1),
            )

        raw_start = time.perf_counter()
        products = self.repo.list_products_live()
        raw_db_ms = (time.perf_counter() - raw_start) * 1000.0
        self._apply_catalog_fault_injection(
            cfg=cfg,
            request_id=request_id,
            route_group="catalog",
            raw_db_ms=raw_db_ms,
        )
        # Refresh durable safe catalog snapshot on successful live read.
        self.repo.save_catalog_snapshot(products)
        dep_ms = (time.perf_counter() - dep_start) * 1000.0

        filtered = self._filter_products(products, category=category, query=query)
        return RequestResult(
            status_code=200,
            body={
                "products": filtered,
                "stale": False,
                "cache_age_seconds": None,
            },
            route_group="catalog",
            dependency_latency_ms=dep_ms,
            degraded_mode=False,
            cache_age_seconds=None,
        )

    def get_product(self, *, request_id: str, product_id: str) -> RequestResult:
        if not product_id or len(product_id) > 80:
            raise BadRequestError("Invalid product identifier")

        cfg = self.get_runtime_config()
        dep_start = time.perf_counter()

        if cfg.degraded_mode:
            snapshot = self.repo.get_catalog_snapshot()
            dep_ms = (time.perf_counter() - dep_start) * 1000.0
            if snapshot is None:
                raise DependencyUnavailableError(
                    "Catalog cache snapshot is unavailable",
                    error_code="catalog_cache_unavailable",
                    dependency_latency_ms=dep_ms,
                )
            items, cached_at_epoch = snapshot
            age_seconds = max(0.0, time.time() - cached_at_epoch)
            if age_seconds > self.settings.catalog_cache_max_age_seconds:
                raise DependencyUnavailableError(
                    "Catalog cache snapshot exceeded safe freshness window",
                    error_code="catalog_cache_expired",
                    dependency_latency_ms=dep_ms,
                )
            match = next((p for p in items if p.get("id") == product_id), None)
            if match is None:
                raise NotFoundError("Product not found", error_code="product_not_found")
            return RequestResult(
                status_code=200,
                body={
                    "product": match,
                    "stale": True,
                    "cache_age_seconds": round(age_seconds, 1),
                },
                route_group="catalog",
                dependency_latency_ms=dep_ms,
                degraded_mode=True,
                cache_age_seconds=round(age_seconds, 1),
            )

        raw_start = time.perf_counter()
        product = self.repo.get_product_live(product_id)
        raw_db_ms = (time.perf_counter() - raw_start) * 1000.0
        self._apply_catalog_fault_injection(
            cfg=cfg,
            request_id=request_id,
            route_group="catalog",
            raw_db_ms=raw_db_ms,
        )
        dep_ms = (time.perf_counter() - dep_start) * 1000.0
        if product is None:
            raise NotFoundError("Product not found", error_code="product_not_found")

        return RequestResult(
            status_code=200,
            body={
                "product": product,
                "stale": False,
                "cache_age_seconds": None,
            },
            route_group="catalog",
            dependency_latency_ms=dep_ms,
            degraded_mode=False,
            cache_age_seconds=None,
        )

    def login(self, *, body: dict[str, Any]) -> RequestResult:
        cfg = self._safe_runtime_config()
        username = body.get("username")
        password = body.get("password")
        if not isinstance(username, str) or not isinstance(password, str) or not username.strip() or not password:
            raise BadRequestError("Username and password are required", error_code="missing_credentials")

        normalized_user = username.strip().lower()
        dep_start = time.perf_counter()
        user = self.repo.get_user_by_username(normalized_user)
        if user is None or not verify_password(
            password,
            str(user.get("password_salt", "")),
            str(user.get("password_hash", "")),
        ):
            dep_ms = (time.perf_counter() - dep_start) * 1000.0
            return RequestResult(
                status_code=401,
                body={
                    "error": "invalid_credentials",
                    "message": "Invalid username or password",
                },
                route_group="login",
                dependency_latency_ms=dep_ms,
                login_success=False,
                degraded_mode=cfg.degraded_mode,
            )

        raw_token = generate_synthetic_token()
        token_digest = hash_token(raw_token)
        session_id = derive_session_id(token_digest)
        now = utc_now()
        expires_at = (now + timedelta(seconds=self.settings.session_ttl_seconds)).isoformat().replace("+00:00", "Z")
        ttl_epoch = int(now.timestamp()) + self.settings.session_ttl_seconds

        session = SessionRecord(
            session_id=session_id,
            user_id=str(user["user_id"]),
            username=str(user["username"]),
            display_name=str(user["display_name"]),
            expires_at=expires_at,
            ttl_epoch=ttl_epoch,
        )
        self.repo.create_session(session, token_digest)
        dep_ms = (time.perf_counter() - dep_start) * 1000.0

        return RequestResult(
            status_code=200,
            body={
                "token": raw_token,
                "token_type": "Bearer",
                "expires_at": expires_at,
                "user": {
                    "id": session.user_id,
                    "username": session.username,
                    "display_name": session.display_name,
                },
            },
            route_group="login",
            dependency_latency_ms=dep_ms,
            session_id=session.session_id,
            login_success=True,
            degraded_mode=cfg.degraded_mode,
        )

    def _build_cart_view(
        self,
        *,
        session_id: str,
        products_by_id: dict[str, dict[str, Any]],
    ) -> dict[str, Any]:
        raw_items = self.repo.get_cart_items(session_id)
        enriched: list[dict[str, Any]] = []
        subtotal_minor = 0
        item_count = 0
        currency = "USD"
        for entry in raw_items:
            pid = entry["product_id"]
            qty = int(entry["quantity"])
            product = products_by_id.get(pid)
            if not product or qty <= 0:
                continue
            price_minor = int(product["price_minor"])
            currency = str(product.get("currency", "USD"))
            line_total = price_minor * qty
            subtotal_minor += line_total
            item_count += qty
            enriched.append(
                {
                    "product_id": pid,
                    "name": product["name"],
                    "price_minor": price_minor,
                    "currency": currency,
                    "quantity": qty,
                    "line_total_minor": line_total,
                    "stock_available": int(product["stock_available"]),
                    "image_url": product.get("image_url"),
                }
            )
        return {
            "session_id": session_id,
            "items": enriched,
            "item_count": item_count,
            "subtotal_minor": subtotal_minor,
            "currency": currency,
        }

    def get_cart(self, *, headers: dict[str, str]) -> RequestResult:
        cfg = self.get_runtime_config()
        dep_start = time.perf_counter()
        session = self._require_session(headers)
        cart_entries = self.repo.get_cart_items(session.session_id)

        products_by_id: dict[str, dict[str, Any]] = {}
        stale = False
        cache_age_seconds: float | None = None
        if cart_entries:
            if cfg.degraded_mode:
                snapshot = self.repo.get_catalog_snapshot()
                if snapshot is not None:
                    items, cached_at_epoch = snapshot
                    age = max(0.0, time.time() - cached_at_epoch)
                    if age <= self.settings.catalog_cache_max_age_seconds:
                        products_by_id = {p["id"]: p for p in items}
                        stale = True
                        cache_age_seconds = round(age, 1)
            if not products_by_id:
                products_by_id = self.repo.get_products_by_ids_live([e["product_id"] for e in cart_entries])

        cart_view = self._build_cart_view(session_id=session.session_id, products_by_id=products_by_id)
        dep_ms = (time.perf_counter() - dep_start) * 1000.0
        return RequestResult(
            status_code=200,
            body={"cart": cart_view, "stale": stale, "cache_age_seconds": cache_age_seconds},
            route_group="cart",
            dependency_latency_ms=dep_ms,
            session_id=session.session_id,
            degraded_mode=cfg.degraded_mode,
            cache_age_seconds=cache_age_seconds,
        )

    def update_cart(
        self,
        *,
        request_id: str,
        headers: dict[str, str],
        body: dict[str, Any],
    ) -> RequestResult:
        cfg = self.get_runtime_config()
        dep_start = time.perf_counter()
        session = self._require_session(headers)

        product_id = body.get("product_id")
        quantity = body.get("quantity")
        mode = str(body.get("mode", "add")).strip().lower()
        if mode not in {"add", "set"}:
            raise BadRequestError("Cart mode must be 'add' or 'set'", session_id=session.session_id)
        if not isinstance(product_id, str) or not product_id.strip():
            raise BadRequestError("product_id is required", session_id=session.session_id)
        if isinstance(quantity, bool) or not isinstance(quantity, int):
            raise BadRequestError("quantity must be an integer", session_id=session.session_id)
        if mode == "add" and (quantity < 1 or quantity > 50):
            raise BadRequestError("quantity must be between 1 and 50", session_id=session.session_id)
        if mode == "set" and (quantity < 0 or quantity > 50):
            raise BadRequestError("quantity must be between 0 and 50", session_id=session.session_id)

        pid = product_id.strip()
        raw_start = time.perf_counter()
        product = self.repo.get_product_live(pid)
        raw_db_ms = (time.perf_counter() - raw_start) * 1000.0
        self._apply_catalog_fault_injection(
            cfg=cfg,
            request_id=request_id,
            route_group="cart",
            raw_db_ms=raw_db_ms,
            session_id=session.session_id,
        )
        if product is None:
            raise NotFoundError("Product not found", error_code="product_not_found", session_id=session.session_id)

        existing_items = self.repo.get_cart_items(session.session_id)
        existing_qty = next((int(i["quantity"]) for i in existing_items if i["product_id"] == pid), 0)
        target_qty = quantity if mode == "set" else existing_qty + quantity

        if target_qty > int(product.get("stock_available", 0)):
            raise ConflictError(
                f"Only {product.get('stock_available', 0)} units available for {product['name']}",
                error_code="insufficient_stock",
                session_id=session.session_id,
            )

        ttl_epoch = int(time.time()) + self.settings.session_ttl_seconds
        self.repo.upsert_cart_item(session.session_id, pid, target_qty, ttl_epoch)

        updated_entries = self.repo.get_cart_items(session.session_id)
        products_by_id = self.repo.get_products_by_ids_live([e["product_id"] for e in updated_entries])
        cart_view = self._build_cart_view(session_id=session.session_id, products_by_id=products_by_id)
        dep_ms = (time.perf_counter() - dep_start) * 1000.0

        return RequestResult(
            status_code=200,
            body={
                "cart": cart_view,
                "message": "Cart updated" if target_qty > 0 else "Item removed from cart",
            },
            route_group="cart",
            dependency_latency_ms=dep_ms,
            session_id=session.session_id,
            cart_added=target_qty > existing_qty,
            degraded_mode=cfg.degraded_mode,
        )

    def remove_cart_item(
        self,
        *,
        headers: dict[str, str],
        product_id: str | None = None,
    ) -> RequestResult:
        cfg = self.get_runtime_config()
        dep_start = time.perf_counter()
        session = self._require_session(headers)
        if product_id:
            ttl_epoch = int(time.time()) + self.settings.session_ttl_seconds
            self.repo.upsert_cart_item(session.session_id, product_id.strip(), 0, ttl_epoch)
        else:
            self.repo.clear_cart(session.session_id)

        updated_entries = self.repo.get_cart_items(session.session_id)
        products_by_id = (
            self.repo.get_products_by_ids_live([e["product_id"] for e in updated_entries]) if updated_entries else {}
        )
        cart_view = self._build_cart_view(session_id=session.session_id, products_by_id=products_by_id)
        dep_ms = (time.perf_counter() - dep_start) * 1000.0

        return RequestResult(
            status_code=200,
            body={"cart": cart_view, "message": "Cart cleared" if not product_id else "Item removed"},
            route_group="cart",
            dependency_latency_ms=dep_ms,
            session_id=session.session_id,
            degraded_mode=cfg.degraded_mode,
        )

    def checkout(
        self,
        *,
        request_id: str,
        headers: dict[str, str],
        body: dict[str, Any],
    ) -> RequestResult:
        cfg = self.get_runtime_config()
        dep_start = time.perf_counter()
        session = self._require_session(headers)

        requested_items: list[dict[str, Any]]
        if isinstance(body.get("items"), list) and len(body["items"]) > 0:
            merged: dict[str, int] = {}
            for raw_item in body["items"]:
                if not isinstance(raw_item, dict):
                    raise BadRequestError("Each checkout item must be an object", session_id=session.session_id)
                pid = raw_item.get("product_id")
                qty = raw_item.get("quantity")
                if not isinstance(pid, str) or not pid.strip():
                    raise BadRequestError(
                        "Each checkout item requires a valid product_id",
                        session_id=session.session_id,
                    )
                if isinstance(qty, bool) or not isinstance(qty, int) or qty < 1 or qty > 50:
                    raise BadRequestError(
                        "Each checkout item quantity must be between 1 and 50",
                        session_id=session.session_id,
                    )
                merged[pid.strip()] = merged.get(pid.strip(), 0) + qty
            requested_items = [{"product_id": pid, "quantity": qty} for pid, qty in merged.items()]
        else:
            cart_items = self.repo.get_cart_items(session.session_id)
            if not cart_items:
                raise BadRequestError("Your cart is empty", error_code="empty_cart", session_id=session.session_id)
            requested_items = [{"product_id": c["product_id"], "quantity": int(c["quantity"])} for c in cart_items]

        # Authoritative live inventory lookup — NEVER consult stale catalog snapshot for checkout.
        raw_start = time.perf_counter()
        products_by_id = self.repo.get_products_by_ids_live([i["product_id"] for i in requested_items])
        raw_db_ms = (time.perf_counter() - raw_start) * 1000.0
        self._apply_catalog_fault_injection(
            cfg=cfg,
            request_id=request_id,
            route_group="checkout",
            raw_db_ms=raw_db_ms,
            session_id=session.session_id,
        )

        order_lines: list[dict[str, Any]] = []
        subtotal_minor = 0
        currency = "USD"
        for item in requested_items:
            pid = item["product_id"]
            qty = int(item["quantity"])
            product = products_by_id.get(pid)
            if product is None:
                raise NotFoundError(
                    f"Product '{pid}' not found",
                    error_code="product_not_found",
                    session_id=session.session_id,
                )
            available = int(product.get("stock_available", 0))
            if available < qty:
                raise ConflictError(
                    f"Insufficient authoritative stock for {product['name']} ({available} left)",
                    error_code="insufficient_stock",
                    session_id=session.session_id,
                )
            unit_price = int(product["price_minor"])
            currency = str(product.get("currency", "USD"))
            line_total = unit_price * qty
            subtotal_minor += line_total
            order_lines.append(
                {
                    "product_id": pid,
                    "name": product["name"],
                    "quantity": qty,
                    "unit_price_minor": unit_price,
                    "line_total_minor": line_total,
                    "currency": currency,
                }
            )

        order_id = f"ord_{secrets.token_hex(6)}"
        created_at = utc_now_iso()
        order_record = {
            "order_id": order_id,
            "session_id": session.session_id,
            "user_id": session.user_id,
            "status": "confirmed",
            "simulated": True,
            "items": order_lines,
            "subtotal_minor": subtotal_minor,
            "currency": currency,
            "created_at": created_at,
        }
        ttl_epoch = int(time.time()) + self.settings.session_ttl_seconds
        self.repo.checkout_decrement_and_record_order(
            session_id=session.session_id,
            line_items=requested_items,
            order_record=order_record,
            ttl_epoch=ttl_epoch,
        )
        dep_ms = (time.perf_counter() - dep_start) * 1000.0

        return RequestResult(
            status_code=200,
            body={
                "order": {
                    "order_id": order_id,
                    "status": "confirmed",
                    "simulated": True,
                    "items": order_lines,
                    "subtotal_minor": subtotal_minor,
                    "currency": currency,
                    "created_at": created_at,
                },
                "request_id": request_id,
            },
            route_group="checkout",
            dependency_latency_ms=dep_ms,
            session_id=session.session_id,
            checkout_completed=True,
            degraded_mode=cfg.degraded_mode,
        )

    def _require_dev_control(self, headers: dict[str, str]) -> None:
        if not self.settings.enable_dev_config_api:
            raise NotFoundError("Not found", error_code="not_found")
        expected = self.settings.dev_control_token
        provided = headers.get("x-dev-control-token", "").strip()
        if not expected or not provided or not hmac.compare_digest(provided, expected):
            raise ForbiddenError("Authorized dev control token required", error_code="dev_control_forbidden")

    def dev_get_config(self, *, headers: dict[str, str]) -> RequestResult:
        self._require_dev_control(headers)
        cfg = self.get_runtime_config(force_refresh=True)
        return RequestResult(
            status_code=200,
            body={
                "workload_id": cfg.workload_id,
                "version": cfg.version,
                "fault_delay_ms": cfg.fault_delay_ms,
                "degraded_mode": cfg.degraded_mode,
                "updated_at": cfg.updated_at,
                "dependency_timeout_ms": self.settings.dependency_timeout_ms,
                "max_fault_delay_ms": self.settings.max_fault_delay_ms,
            },
            route_group="dev_config",
            degraded_mode=cfg.degraded_mode,
        )

    def dev_update_config(self, *, headers: dict[str, str], body: dict[str, Any]) -> RequestResult:
        self._require_dev_control(headers)
        expected_version = body.get("expected_version")
        fault_delay_ms = body.get("fault_delay_ms", 0)
        degraded_mode = body.get("degraded_mode", False)

        if isinstance(expected_version, bool) or not isinstance(expected_version, int) or expected_version < 0:
            raise BadRequestError("expected_version must be a non-negative integer")
        if isinstance(fault_delay_ms, bool) or not isinstance(fault_delay_ms, int):
            raise BadRequestError("fault_delay_ms must be an integer")
        if fault_delay_ms < 0 or fault_delay_ms > self.settings.max_fault_delay_ms:
            raise BadRequestError(
                f"fault_delay_ms must be between 0 and {self.settings.max_fault_delay_ms}",
            )
        if not isinstance(degraded_mode, bool):
            raise BadRequestError("degraded_mode must be a boolean")

        updated = self.repo.update_config(
            self.settings.workload_id,
            expected_version=expected_version,
            fault_delay_ms=fault_delay_ms,
            degraded_mode=degraded_mode,
        )
        self.invalidate_config_cache()
        return RequestResult(
            status_code=200,
            body={
                "workload_id": updated.workload_id,
                "version": updated.version,
                "fault_delay_ms": updated.fault_delay_ms,
                "degraded_mode": updated.degraded_mode,
                "updated_at": updated.updated_at,
            },
            route_group="dev_config",
            degraded_mode=updated.degraded_mode,
        )
