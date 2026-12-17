"""Contract, telemetry, fault-injection, and repository tests for Frosty Finds."""

from __future__ import annotations

import base64
from dataclasses import replace
from decimal import Decimal
import io
import json
import logging
import sys
from pathlib import Path
import time
import types
import unittest

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.config import Settings  # noqa: E402
from app.handler import create_service, handle_api_event  # noqa: E402
from app.models import ConflictError  # noqa: E402
from app.repository import DynamoDBRepository, LocalSQLiteRepository  # noqa: E402
from app.seed_data import build_seed_products, build_seed_users  # noqa: E402


def _make_settings(**overrides) -> Settings:
    base = Settings(
        workload_id="frosty-finds-test",
        storage_backend="local",
        app_table_name="",
        app_config_table_name="",
        aws_region=None,
        dynamodb_endpoint_url=None,
        local_db_path=":memory:",
        cors_allowed_origins=("http://localhost:5173",),
        config_cache_ttl_seconds=0.0,
        catalog_cache_max_age_seconds=3600,
        dependency_timeout_ms=120,
        max_fault_delay_ms=1000,
        session_ttl_seconds=3600,
        allow_demo_client_id_header=True,
        enable_dev_config_api=False,
        dev_control_token="",
        enable_dev_diagnostics=False,
        auto_seed_local=True,
    )
    return replace(base, **overrides)


class _LogCapture:
    """Capture structured JSON lines emitted on frosty_finds.telemetry."""

    def __init__(self) -> None:
        self.stream = io.StringIO()
        self.logger = logging.getLogger("frosty_finds.telemetry")
        self.handler = logging.StreamHandler(self.stream)
        self.handler.setFormatter(logging.Formatter("%(message)s"))

    def __enter__(self) -> "_LogCapture":
        self.logger.addHandler(self.handler)
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.logger.removeHandler(self.handler)

    def events(self) -> list[dict]:
        lines = [line.strip() for line in self.stream.getvalue().splitlines() if line.strip()]
        return [json.loads(line) for line in lines]


def _event(
    method: str,
    path: str,
    *,
    body: dict | None = None,
    headers: dict[str, str] | None = None,
    query: dict[str, str] | None = None,
    stage: str | None = None,
    b64: bool = False,
) -> dict:
    raw_body = json.dumps(body) if body is not None else None
    if raw_body is not None and b64:
        raw_body = base64.b64encode(raw_body.encode("utf-8")).decode("ascii")
    ev = {
        "httpMethod": method,
        "path": path,
        "resource": "/{proxy+}" if stage else path,
        "headers": headers or {},
        "queryStringParameters": query,
        "body": raw_body,
        "isBase64Encoded": b64,
        "requestContext": {},
    }
    if stage:
        ev["requestContext"]["stage"] = stage
        ev["requestContext"]["requestId"] = "apigw_req_1234=="
    return ev


class ApiContractTests(unittest.TestCase):
    def setUp(self) -> None:
        self.settings = _make_settings()
        self.repo = LocalSQLiteRepository(":memory:")
        self.service = create_service(self.settings, self.repo)

    def test_health_and_cors_headers(self) -> None:
        with _LogCapture() as logs:
            resp = handle_api_event(
                _event(
                    "GET",
                    "/health",
                    headers={
                        "Origin": "http://localhost:5173",
                        "X-Request-Id": "req-health-1",
                        "X-Demo-Client-ID": "sim-client-42",
                    },
                ),
                service=self.service,
            )

        self.assertEqual(resp["statusCode"], 200)
        self.assertEqual(resp["headers"]["X-Request-Id"], "req-health-1")
        self.assertEqual(resp["headers"]["Access-Control-Allow-Origin"], "http://localhost:5173")
        body = json.loads(resp["body"])
        self.assertTrue(body["ok"])

        ev = logs.events()[-1]
        self.assertEqual(ev["event_type"], "request")
        self.assertEqual(ev["schema_version"], 1)
        self.assertEqual(ev["workload_id"], "frosty-finds-test")
        self.assertEqual(ev["request_id"], "req-health-1")
        self.assertIsNone(ev["gateway_request_id"])
        self.assertEqual(ev["route_group"], "health")
        self.assertEqual(ev["status"], 200)
        self.assertEqual(ev["client_id"], "sim-client-42")
        self.assertIsNone(ev["dependency_latency_ms"])
        self.assertFalse(ev["dependency_error"])

    def test_catalog_list_detail_and_404(self) -> None:
        with _LogCapture() as logs:
            resp = handle_api_event(
                _event("GET", "/prod/products", stage="prod", headers={"X-Request-Id": "req-catalog-1"}),
                service=self.service,
            )
        self.assertEqual(resp["statusCode"], 200)
        self.assertEqual(logs.events()[-1]["gateway_request_id"], "apigw_req_1234==")
        data = json.loads(resp["body"])
        self.assertFalse(data["stale"])
        self.assertIsNone(data["cache_age_seconds"])
        self.assertEqual(len(data["products"]), 8)
        for p in data["products"]:
            for required_key in ("id", "name", "price_minor", "currency", "description", "stock_available"):
                self.assertIn(required_key, p)

        detail_resp = handle_api_event(
            _event("GET", "/products/merino-cable-scarf"),
            service=self.service,
        )
        self.assertEqual(detail_resp["statusCode"], 200)
        detail = json.loads(detail_resp["body"])
        self.assertEqual(detail["product"]["id"], "merino-cable-scarf")

        missing_resp = handle_api_event(
            _event("GET", "/products/does-not-exist", headers={"X-Request-Id": "req-404"}),
            service=self.service,
        )
        self.assertEqual(missing_resp["statusCode"], 404)
        err = json.loads(missing_resp["body"])
        self.assertEqual(err["error"], "product_not_found")
        self.assertEqual(err["request_id"], "req-404")

    def test_login_cart_checkout_and_no_secret_leak_in_logs(self) -> None:
        with _LogCapture() as logs:
            bad_login = handle_api_event(
                _event("POST", "/login", body={"username": "clara.winter", "password": "wrong-password"}),
                service=self.service,
            )
            self.assertEqual(bad_login["statusCode"], 401)

            good_login = handle_api_event(
                _event("POST", "/login", body={"username": "clara.winter", "password": "frost-demo-clara"}, b64=True),
                service=self.service,
            )
            self.assertEqual(good_login["statusCode"], 200)
            token = json.loads(good_login["body"])["token"]
            self.assertTrue(token.startswith("ff_tok_"))

            unauth_cart = handle_api_event(
                _event("POST", "/cart", body={"product_id": "merino-cable-scarf", "quantity": 2}),
                service=self.service,
            )
            self.assertEqual(unauth_cart["statusCode"], 401)

            add_cart = handle_api_event(
                _event(
                    "POST",
                    "/cart",
                    headers={"Authorization": f"Bearer {token}"},
                    body={"product_id": "merino-cable-scarf", "quantity": 2},
                ),
                service=self.service,
            )
            self.assertEqual(add_cart["statusCode"], 200)
            cart_body = json.loads(add_cart["body"])
            self.assertEqual(cart_body["cart"]["item_count"], 2)
            self.assertEqual(cart_body["cart"]["subtotal_minor"], 9600)

            checkout = handle_api_event(
                _event("POST", "/checkout", headers={"Authorization": f"Bearer {token}"}, body={}),
                service=self.service,
            )
            self.assertEqual(checkout["statusCode"], 200)
            order = json.loads(checkout["body"])["order"]
            self.assertTrue(order["simulated"])
            self.assertEqual(order["status"], "confirmed")
            self.assertEqual(order["subtotal_minor"], 9600)

            after_prod = handle_api_event(_event("GET", "/products/merino-cable-scarf"), service=self.service)
            self.assertEqual(json.loads(after_prod["body"])["product"]["stock_available"], 318)

            # Second checkout with empty cart fails cleanly.
            empty_checkout = handle_api_event(
                _event("POST", "/checkout", headers={"Authorization": f"Bearer {token}"}, body={}),
                service=self.service,
            )
            self.assertEqual(empty_checkout["statusCode"], 400)

        raw_log_dump = logs.stream.getvalue()
        self.assertNotIn("frost-demo-clara", raw_log_dump)
        self.assertNotIn("wrong-password", raw_log_dump)
        self.assertNotIn(token, raw_log_dump)

        events = logs.events()
        self.assertFalse(events[0]["login_success"])
        self.assertTrue(events[1]["login_success"])
        self.assertTrue(events[1]["session_id"].startswith("sess_"))
        self.assertTrue(events[3]["cart_added"])
        self.assertTrue(events[4]["checkout_completed"])

    def test_fault_injection_degraded_cache_and_authoritative_checkout_failure(self) -> None:
        cfg = self.repo.get_config(self.settings.workload_id)
        # Inject slow DB delay within timeout -> live read succeeds slowly.
        cfg = self.repo.update_config(
            self.settings.workload_id,
            expected_version=cfg.version,
            fault_delay_ms=80,
            degraded_mode=False,
        )
        with _LogCapture() as logs:
            slow_resp = handle_api_event(_event("GET", "/products"), service=self.service)
        self.assertEqual(slow_resp["statusCode"], 200)
        slow_ev = logs.events()[-1]
        self.assertGreaterEqual(slow_ev["dependency_latency_ms"], 55.0)
        self.assertFalse(slow_ev["dependency_error"])

        # Enable degraded_mode alongside huge fault delay (> timeout 120ms):
        # Catalog MUST skip slow path and serve safe cache quickly; checkout MUST fail 503!
        cfg = self.repo.update_config(
            self.settings.workload_id,
            expected_version=cfg.version,
            fault_delay_ms=300,
            degraded_mode=True,
        )
        login_resp = handle_api_event(
            _event("POST", "/login", body={"username": "shopper1", "password": "frost-demo-shopper"}),
            service=self.service,
        )
        token = json.loads(login_resp["body"])["token"]

        with _LogCapture() as logs:
            cached_catalog = handle_api_event(_event("GET", "/products"), service=self.service)
            self.assertEqual(cached_catalog["statusCode"], 200)
            cat_body = json.loads(cached_catalog["body"])
            self.assertTrue(cat_body["stale"])
            self.assertIsNotNone(cat_body["cache_age_seconds"])

            cached_detail = handle_api_event(_event("GET", "/products/cedar-hearth-candle"), service=self.service)
            self.assertEqual(cached_detail["statusCode"], 200)
            self.assertTrue(json.loads(cached_detail["body"])["stale"])

            # Authoritative checkout refuses stale cache and times out cleanly.
            failed_checkout = handle_api_event(
                _event(
                    "POST",
                    "/checkout",
                    headers={"Authorization": f"Bearer {token}"},
                    body={"items": [{"product_id": "cedar-hearth-candle", "quantity": 1}]},
                ),
                service=self.service,
            )
            self.assertEqual(failed_checkout["statusCode"], 503)
            self.assertEqual(json.loads(failed_checkout["body"])["error"], "dependency_timeout")

        evs = logs.events()
        self.assertTrue(evs[0]["degraded_mode"])
        self.assertLess(evs[0]["latency_ms"], 80.0)
        self.assertTrue(evs[2]["dependency_error"])
        self.assertGreaterEqual(evs[2]["dependency_latency_ms"], 95.0)
        self.assertTrue(evs[2]["session_id"].startswith("sess_"))
        self.assertFalse(evs[2]["checkout_completed"])

    def test_expired_catalog_cache_fails_gracefully(self) -> None:
        short_cache_settings = _make_settings(catalog_cache_max_age_seconds=1)
        svc = create_service(short_cache_settings, self.repo)
        # Force snapshot age older than 1s by writing an aged timestamp directly.
        self.repo._conn.execute(
            "UPDATE app_items SET data_json = json_set(data_json, '$.cached_at_epoch', ?) WHERE pk = 'CACHE#CATALOG'",
            (int(time.time()) - 10,),
        )
        self.repo._conn.commit()

        cfg = self.repo.get_config(short_cache_settings.workload_id)
        self.repo.update_config(
            short_cache_settings.workload_id,
            expected_version=cfg.version,
            fault_delay_ms=0,
            degraded_mode=True,
        )
        resp = handle_api_event(_event("GET", "/products"), service=svc)
        self.assertEqual(resp["statusCode"], 503)
        self.assertEqual(json.loads(resp["body"])["error"], "catalog_cache_expired")

    def test_dev_config_endpoint_requires_explicit_enable_and_token(self) -> None:
        # Disabled by default -> 404.
        resp_disabled = handle_api_event(_event("GET", "/_dev/config"), service=self.service)
        self.assertEqual(resp_disabled["statusCode"], 404)

        dev_settings = _make_settings(enable_dev_config_api=True, dev_control_token="secret-dev-token")
        dev_svc = create_service(dev_settings, self.repo)

        resp_no_tok = handle_api_event(_event("GET", "/_dev/config"), service=dev_svc)
        self.assertEqual(resp_no_tok["statusCode"], 403)

        resp_get = handle_api_event(
            _event("GET", "/_dev/config", headers={"X-Dev-Control-Token": "secret-dev-token"}),
            service=dev_svc,
        )
        self.assertEqual(resp_get["statusCode"], 200)
        version = json.loads(resp_get["body"])["version"]

        resp_put = handle_api_event(
            _event(
                "PUT",
                "/_dev/config",
                headers={"X-Dev-Control-Token": "secret-dev-token"},
                body={"expected_version": version, "fault_delay_ms": 50, "degraded_mode": True},
            ),
            service=dev_svc,
        )
        self.assertEqual(resp_put["statusCode"], 200)
        self.assertEqual(json.loads(resp_put["body"])["version"], version + 1)

        # Conditional stale version rejected with 409.
        resp_conflict = handle_api_event(
            _event(
                "PUT",
                "/_dev/config",
                headers={"X-Dev-Control-Token": "secret-dev-token"},
                body={"expected_version": version, "fault_delay_ms": 0, "degraded_mode": False},
            ),
            service=dev_svc,
        )
        self.assertEqual(resp_conflict["statusCode"], 409)


class _FakeCond:
    def __init__(self, fn) -> None:
        self.fn = fn

    def __and__(self, other: "_FakeCond") -> "_FakeCond":
        return _FakeCond(lambda item: self.fn(item) and other.fn(item))


class _FakeKeyBuilder:
    def __init__(self, name: str) -> None:
        self.name = name

    def eq(self, value) -> _FakeCond:
        return _FakeCond(lambda item: item is not None and item.get(self.name) == value)

    def begins_with(self, prefix: str) -> _FakeCond:
        return _FakeCond(lambda item: item is not None and str(item.get(self.name, "")).startswith(prefix))


class _FakeAttrBuilder:
    def __init__(self, name: str) -> None:
        self.name = name

    def not_exists(self) -> _FakeCond:
        return _FakeCond(lambda item: item is None)

    def exists(self) -> _FakeCond:
        return _FakeCond(lambda item: item is not None)

    def eq(self, value) -> _FakeCond:
        return _FakeCond(lambda item: item is not None and item.get(self.name) == value)

    def gte(self, value) -> _FakeCond:
        return _FakeCond(lambda item: item is not None and item.get(self.name, 0) >= value)


class _FakeConditionalCheckFailed(Exception):
    pass


class _FakeTable:
    def __init__(self, pk_name: str, sk_name: str | None = None) -> None:
        self.pk_name = pk_name
        self.sk_name = sk_name
        self.items: dict[tuple, dict] = {}
        self.meta = types.SimpleNamespace(
            client=types.SimpleNamespace(
                exceptions=types.SimpleNamespace(ConditionalCheckFailedException=_FakeConditionalCheckFailed)
            )
        )

    def _key(self, key_dict: dict) -> tuple:
        return (key_dict[self.pk_name], key_dict[self.sk_name]) if self.sk_name else (key_dict[self.pk_name],)

    def get_item(self, Key: dict) -> dict:
        item = self.items.get(self._key(Key))
        return {"Item": dict(item)} if item else {}

    def put_item(self, Item: dict, ConditionExpression: _FakeCond | None = None) -> dict:
        k = self._key(Item)
        existing = self.items.get(k)
        if ConditionExpression is not None and not ConditionExpression.fn(existing):
            raise _FakeConditionalCheckFailed()
        self.items[k] = dict(Item)
        return {}

    def update_item(
        self,
        Key: dict,
        UpdateExpression: str,
        ConditionExpression: _FakeCond | None = None,
        ExpressionAttributeValues: dict | None = None,
    ) -> dict:
        k = self._key(Key)
        existing = self.items.get(k)
        if ConditionExpression is not None and not ConditionExpression.fn(existing):
            raise _FakeConditionalCheckFailed()
        vals = ExpressionAttributeValues or {}
        if existing is None:
            existing = dict(Key)
        else:
            existing = dict(existing)
        if "stock_available - :qty" in UpdateExpression:
            existing["stock_available"] = int(existing["stock_available"]) - int(vals[":qty"])
        elif "stock_available + :qty" in UpdateExpression:
            existing["stock_available"] = int(existing["stock_available"]) + int(vals[":qty"])
        if ":now" in vals:
            existing["updated_at"] = vals[":now"]
        self.items[k] = existing
        return {}

    def delete_item(self, Key: dict) -> dict:
        self.items.pop(self._key(Key), None)
        return {}

    def query(self, KeyConditionExpression: _FakeCond) -> dict:
        matched = [dict(v) for v in self.items.values() if KeyConditionExpression.fn(v)]
        return {"Items": matched}

    def batch_writer(self):
        table = self

        class _Batch:
            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb):
                return False

            def put_item(self, Item: dict):
                table.put_item(Item=Item)

            def delete_item(self, Key: dict):
                table.delete_item(Key=Key)

        return _Batch()


class DynamoDBRepositoryUnitTests(unittest.TestCase):
    def setUp(self) -> None:
        self._orig_boto3 = sys.modules.get("boto3")
        self._orig_botocore = sys.modules.get("botocore")

        boto3_mod = types.ModuleType("boto3")
        ddb_mod = types.ModuleType("boto3.dynamodb")
        cond_mod = types.ModuleType("boto3.dynamodb.conditions")
        cond_mod.Key = _FakeKeyBuilder
        cond_mod.Attr = _FakeAttrBuilder
        botocore_mod = types.ModuleType("botocore")
        exc_mod = types.ModuleType("botocore.exceptions")
        exc_mod.BotoCoreError = RuntimeError
        exc_mod.ClientError = RuntimeError

        sys.modules["boto3"] = boto3_mod
        sys.modules["boto3.dynamodb"] = ddb_mod
        sys.modules["boto3.dynamodb.conditions"] = cond_mod
        sys.modules["botocore"] = botocore_mod
        sys.modules["botocore.exceptions"] = exc_mod

        self.app_table = _FakeTable("pk", "sk")
        self.cfg_table = _FakeTable("workload_id")
        fake_resource = types.SimpleNamespace(
            Table=lambda name: self.app_table if name == "app-tbl" else self.cfg_table
        )
        self.repo = DynamoDBRepository(
            app_table_name="app-tbl",
            app_config_table_name="cfg-tbl",
            dynamodb_resource=fake_resource,
        )

    def tearDown(self) -> None:
        for mod_name, orig in (("boto3", self._orig_boto3), ("botocore", self._orig_botocore)):
            if orig is None:
                sys.modules.pop(mod_name, None)
            else:
                sys.modules[mod_name] = orig

    def test_seed_conditional_config_and_atomic_rollback(self) -> None:
        counts = self.repo.seed(
            products=build_seed_products(),
            users=build_seed_users(),
            workload_id="frosty-finds",
        )
        self.assertEqual(counts["products"], 8)
        self.assertEqual(counts["users"], 4)

        cfg = self.repo.get_config("frosty-finds")
        self.assertEqual(cfg.version, 1)
        updated = self.repo.update_config(
            "frosty-finds",
            expected_version=1,
            fault_delay_ms=250,
            degraded_mode=True,
        )
        self.assertEqual(updated.version, 2)
        with self.assertRaises(ConflictError):
            self.repo.update_config(
                "frosty-finds",
                expected_version=1,
                fault_delay_ms=0,
                degraded_mode=False,
            )

        # Verify rollback restores item 1 stock when item 2 fails stock check.
        before = self.repo.get_product_live("merino-cable-scarf")["stock_available"]
        with self.assertRaises(ConflictError):
            self.repo.checkout_decrement_and_record_order(
                session_id="sess_test",
                line_items=[
                    {"product_id": "merino-cable-scarf", "quantity": 2},
                    {"product_id": "solstice-gift-hamper", "quantity": 999},
                ],
                order_record={"order_id": "ord_fail", "subtotal_minor": 100},
                ttl_epoch=int(time.time()) + 3600,
            )
        after = self.repo.get_product_live("merino-cable-scarf")["stock_available"]
        self.assertEqual(after, before)

        # Verify Decimal values returned by DynamoDB convert cleanly to JSON-native ints/floats.
        self.app_table.items[("CACHE#CATALOG", "SNAPSHOT")]["cached_at_epoch"] = Decimal("1700000000")
        snap = self.repo.get_catalog_snapshot()
        self.assertIsNotNone(snap)
        self.assertEqual(snap[1], 1700000000.0)


if __name__ == "__main__":
    unittest.main()
