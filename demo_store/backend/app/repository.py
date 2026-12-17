"""Repository abstractions for Frosty Finds (DynamoDB + Local SQLite)."""

from __future__ import annotations

from contextlib import contextmanager
import json
from pathlib import Path
import sqlite3
import threading
import time
from typing import Any, Iterator, Protocol

from .models import (
    ConflictError,
    DependencyUnavailableError,
    RuntimeConfig,
    SessionRecord,
    decimal_to_native,
    native_to_dynamodb,
    utc_now_iso,
)


class StoreRepository(Protocol):
    """Storage interface implemented identically by DynamoDB and LocalSQLite."""

    def get_config(self, workload_id: str) -> RuntimeConfig: ...

    def update_config(
        self,
        workload_id: str,
        *,
        expected_version: int,
        fault_delay_ms: int,
        degraded_mode: bool,
    ) -> RuntimeConfig: ...

    def list_products_live(self) -> list[dict[str, Any]]: ...

    def get_product_live(self, product_id: str) -> dict[str, Any] | None: ...

    def get_products_by_ids_live(self, product_ids: list[str]) -> dict[str, dict[str, Any]]: ...

    def get_catalog_snapshot(self) -> tuple[list[dict[str, Any]], float] | None: ...

    def save_catalog_snapshot(self, products: list[dict[str, Any]]) -> None: ...

    def get_user_by_username(self, username: str) -> dict[str, Any] | None: ...

    def create_session(self, session: SessionRecord, token_digest: str) -> None: ...

    def get_session_by_token_digest(self, token_digest: str) -> SessionRecord | None: ...

    def get_cart_items(self, session_id: str) -> list[dict[str, Any]]: ...

    def upsert_cart_item(
        self,
        session_id: str,
        product_id: str,
        quantity: int,
        ttl_epoch: int,
    ) -> None: ...

    def clear_cart(self, session_id: str) -> None: ...

    def checkout_decrement_and_record_order(
        self,
        *,
        session_id: str,
        line_items: list[dict[str, Any]],
        order_record: dict[str, Any],
        ttl_epoch: int,
    ) -> None: ...

    def seed(
        self,
        *,
        products: list[dict[str, Any]],
        users: list[dict[str, Any]],
        workload_id: str,
        reset: bool = False,
    ) -> dict[str, int]: ...


class DynamoDBRepository:
    """AWS DynamoDB storage implementation using boto3 resource APIs."""

    def __init__(
        self,
        *,
        app_table_name: str,
        app_config_table_name: str,
        region_name: str | None = None,
        endpoint_url: str | None = None,
        dynamodb_resource: Any = None,
    ) -> None:
        if not app_table_name or not app_config_table_name:
            raise ValueError("APP_TABLE_NAME and APP_CONFIG_TABLE_NAME are required for DynamoDB mode")

        if dynamodb_resource is None:
            import boto3
            from botocore.config import Config

            client_config = Config(
                retries={"total_max_attempts": 2, "mode": "standard"},
                connect_timeout=3,
                read_timeout=5,
            )
            kwargs: dict[str, Any] = {"config": client_config}
            if region_name:
                kwargs["region_name"] = region_name
            if endpoint_url:
                kwargs["endpoint_url"] = endpoint_url
            dynamodb_resource = boto3.resource("dynamodb", **kwargs)

        from boto3.dynamodb.conditions import Attr, Key
        from botocore.exceptions import BotoCoreError, ClientError

        self._Attr = Attr
        self._Key = Key
        self._BotoCoreError = BotoCoreError
        self._ClientError = ClientError
        self._app_table = dynamodb_resource.Table(app_table_name)
        self._config_table = dynamodb_resource.Table(app_config_table_name)

    def _translate_error(self, exc: Exception, operation: str) -> DependencyUnavailableError:
        return DependencyUnavailableError(f"Store storage unavailable during {operation}")

    def get_config(self, workload_id: str) -> RuntimeConfig:
        try:
            resp = self._config_table.get_item(Key={"workload_id": workload_id})
        except (self._ClientError, self._BotoCoreError) as exc:
            raise self._translate_error(exc, "config_read") from exc

        item = resp.get("Item")
        if not item:
            return RuntimeConfig(workload_id=workload_id, version=0, fault_delay_ms=0, degraded_mode=False)

        native = decimal_to_native(item)
        return RuntimeConfig(
            workload_id=str(native.get("workload_id", workload_id)),
            version=int(native.get("version", 0)),
            fault_delay_ms=int(native.get("fault_delay_ms", 0)),
            degraded_mode=bool(native.get("degraded_mode", False)),
            updated_at=native.get("updated_at"),
        )

    def update_config(
        self,
        workload_id: str,
        *,
        expected_version: int,
        fault_delay_ms: int,
        degraded_mode: bool,
    ) -> RuntimeConfig:
        now_iso = utc_now_iso()
        new_version = expected_version + 1
        item = {
            "workload_id": workload_id,
            "version": new_version,
            "fault_delay_ms": int(fault_delay_ms),
            "degraded_mode": bool(degraded_mode),
            "updated_at": now_iso,
        }
        cond = (
            self._Attr("workload_id").not_exists()
            if expected_version == 0
            else self._Attr("version").eq(expected_version)
        )
        try:
            self._config_table.put_item(Item=item, ConditionExpression=cond)
        except self._config_table.meta.client.exceptions.ConditionalCheckFailedException as exc:
            raise ConflictError(
                f"Config version conflict; expected version {expected_version}",
                error_code="config_version_conflict",
            ) from exc
        except (self._ClientError, self._BotoCoreError) as exc:
            raise self._translate_error(exc, "config_write") from exc

        return RuntimeConfig(
            workload_id=workload_id,
            version=new_version,
            fault_delay_ms=int(fault_delay_ms),
            degraded_mode=bool(degraded_mode),
            updated_at=now_iso,
        )

    def list_products_live(self) -> list[dict[str, Any]]:
        try:
            items: list[dict[str, Any]] = []
            kwargs: dict[str, Any] = {
                "KeyConditionExpression": self._Key("pk").eq("PRODUCT") & self._Key("sk").begins_with("PROD#"),
            }
            while True:
                resp = self._app_table.query(**kwargs)
                items.extend(decimal_to_native(item) for item in resp.get("Items", []))
                last_key = resp.get("LastEvaluatedKey")
                if not last_key:
                    break
                kwargs["ExclusiveStartKey"] = last_key
        except (self._ClientError, self._BotoCoreError) as exc:
            raise self._translate_error(exc, "catalog_read") from exc

        return sorted([self._strip_keys(item) for item in items], key=lambda p: p.get("name", ""))

    def get_product_live(self, product_id: str) -> dict[str, Any] | None:
        try:
            resp = self._app_table.get_item(Key={"pk": "PRODUCT", "sk": f"PROD#{product_id}"})
        except (self._ClientError, self._BotoCoreError) as exc:
            raise self._translate_error(exc, "product_read") from exc

        item = resp.get("Item")
        return self._strip_keys(decimal_to_native(item)) if item else None

    def get_products_by_ids_live(self, product_ids: list[str]) -> dict[str, dict[str, Any]]:
        result: dict[str, dict[str, Any]] = {}
        for pid in dict.fromkeys(product_ids):
            prod = self.get_product_live(pid)
            if prod is not None:
                result[pid] = prod
        return result

    def get_catalog_snapshot(self) -> tuple[list[dict[str, Any]], float] | None:
        try:
            resp = self._app_table.get_item(Key={"pk": "CACHE#CATALOG", "sk": "SNAPSHOT"})
        except (self._ClientError, self._BotoCoreError) as exc:
            raise self._translate_error(exc, "catalog_cache_read") from exc

        item = resp.get("Item")
        if not item:
            return None
        native = decimal_to_native(item)
        products = native.get("items", [])
        cached_at_epoch = float(native.get("cached_at_epoch", 0))
        return products, cached_at_epoch

    def save_catalog_snapshot(self, products: list[dict[str, Any]]) -> None:
        now_epoch = int(time.time())
        snapshot_item = native_to_dynamodb(
            {
                "pk": "CACHE#CATALOG",
                "sk": "SNAPSHOT",
                "items": products,
                "item_count": len(products),
                "cached_at": utc_now_iso(),
                "cached_at_epoch": now_epoch,
            }
        )
        try:
            self._app_table.put_item(Item=snapshot_item)
        except (self._ClientError, self._BotoCoreError) as exc:
            raise self._translate_error(exc, "catalog_cache_write") from exc

    def get_user_by_username(self, username: str) -> dict[str, Any] | None:
        try:
            resp = self._app_table.get_item(Key={"pk": f"USER#{username}", "sk": "PROFILE"})
        except (self._ClientError, self._BotoCoreError) as exc:
            raise self._translate_error(exc, "user_read") from exc

        item = resp.get("Item")
        return self._strip_keys(decimal_to_native(item)) if item else None

    def create_session(self, session: SessionRecord, token_digest: str) -> None:
        item = {
            "pk": f"SESSION#{token_digest}",
            "sk": "META",
            "session_id": session.session_id,
            "user_id": session.user_id,
            "username": session.username,
            "display_name": session.display_name,
            "expires_at": session.expires_at,
            "ttl_epoch": int(session.ttl_epoch),
        }
        try:
            self._app_table.put_item(Item=item)
        except (self._ClientError, self._BotoCoreError) as exc:
            raise self._translate_error(exc, "session_write") from exc

    def get_session_by_token_digest(self, token_digest: str) -> SessionRecord | None:
        try:
            resp = self._app_table.get_item(Key={"pk": f"SESSION#{token_digest}", "sk": "META"})
        except (self._ClientError, self._BotoCoreError) as exc:
            raise self._translate_error(exc, "session_read") from exc

        item = resp.get("Item")
        if not item:
            return None
        native = decimal_to_native(item)
        return SessionRecord(
            session_id=str(native["session_id"]),
            user_id=str(native["user_id"]),
            username=str(native["username"]),
            display_name=str(native["display_name"]),
            expires_at=str(native["expires_at"]),
            ttl_epoch=int(native.get("ttl_epoch", 0)),
        )

    def get_cart_items(self, session_id: str) -> list[dict[str, Any]]:
        try:
            resp = self._app_table.query(
                KeyConditionExpression=self._Key("pk").eq(f"CART#{session_id}") & self._Key("sk").begins_with("ITEM#"),
            )
        except (self._ClientError, self._BotoCoreError) as exc:
            raise self._translate_error(exc, "cart_read") from exc

        return [
            {
                "product_id": str(item["product_id"]),
                "quantity": int(decimal_to_native(item["quantity"])),
                "updated_at": str(item.get("updated_at", "")),
            }
            for item in resp.get("Items", [])
        ]

    def upsert_cart_item(
        self,
        session_id: str,
        product_id: str,
        quantity: int,
        ttl_epoch: int,
    ) -> None:
        key = {"pk": f"CART#{session_id}", "sk": f"ITEM#{product_id}"}
        try:
            if quantity <= 0:
                self._app_table.delete_item(Key=key)
                return
            self._app_table.put_item(
                Item={
                    **key,
                    "session_id": session_id,
                    "product_id": product_id,
                    "quantity": int(quantity),
                    "updated_at": utc_now_iso(),
                    "ttl_epoch": int(ttl_epoch),
                }
            )
        except (self._ClientError, self._BotoCoreError) as exc:
            raise self._translate_error(exc, "cart_write") from exc

    def clear_cart(self, session_id: str) -> None:
        items = self.get_cart_items(session_id)
        if not items:
            return
        try:
            with self._app_table.batch_writer() as batch:
                for entry in items:
                    batch.delete_item(Key={"pk": f"CART#{session_id}", "sk": f"ITEM#{entry['product_id']}"})
        except (self._ClientError, self._BotoCoreError) as exc:
            raise self._translate_error(exc, "cart_clear") from exc

    def checkout_decrement_and_record_order(
        self,
        *,
        session_id: str,
        line_items: list[dict[str, Any]],
        order_record: dict[str, Any],
        ttl_epoch: int,
    ) -> None:
        decremented: list[tuple[str, int]] = []
        now_iso = utc_now_iso()
        try:
            for line in line_items:
                pid = str(line["product_id"])
                qty = int(line["quantity"])
                self._app_table.update_item(
                    Key={"pk": "PRODUCT", "sk": f"PROD#{pid}"},
                    UpdateExpression="SET stock_available = stock_available - :qty, updated_at = :now",
                    ConditionExpression=self._Attr("pk").exists() & self._Attr("stock_available").gte(qty),
                    ExpressionAttributeValues={":qty": qty, ":now": now_iso},
                )
                decremented.append((pid, qty))
        except self._app_table.meta.client.exceptions.ConditionalCheckFailedException as exc:
            self._rollback_stock(decremented, now_iso)
            raise ConflictError(
                "Authoritative stock changed; insufficient inventory to complete checkout",
                error_code="insufficient_stock",
            ) from exc
        except (self._ClientError, self._BotoCoreError) as exc:
            self._rollback_stock(decremented, now_iso)
            raise self._translate_error(exc, "checkout_stock_update") from exc

        order_item = native_to_dynamodb(
            {
                "pk": f"ORDER#{order_record['order_id']}",
                "sk": "META",
                **order_record,
                "ttl_epoch": int(ttl_epoch),
            }
        )
        try:
            self._app_table.put_item(Item=order_item)
        except (self._ClientError, self._BotoCoreError) as exc:
            raise self._translate_error(exc, "order_write") from exc

        self.clear_cart(session_id)

    def _rollback_stock(self, decremented: list[tuple[str, int]], now_iso: str) -> None:
        for pid, qty in decremented:
            try:
                self._app_table.update_item(
                    Key={"pk": "PRODUCT", "sk": f"PROD#{pid}"},
                    UpdateExpression="SET stock_available = stock_available + :qty, updated_at = :now",
                    ConditionExpression=self._Attr("pk").exists(),
                    ExpressionAttributeValues={":qty": qty, ":now": now_iso},
                )
            except Exception:
                # Best-effort compensation; caller receives ConflictError or DependencyUnavailableError.
                pass

    def seed(
        self,
        *,
        products: list[dict[str, Any]],
        users: list[dict[str, Any]],
        workload_id: str,
        reset: bool = False,
    ) -> dict[str, int]:
        try:
            existing_products = self.list_products_live()
            seeded_products = 0
            if reset or not existing_products:
                with self._app_table.batch_writer() as batch:
                    for product in products:
                        batch.put_item(
                            Item=native_to_dynamodb(
                                {
                                    "pk": "PRODUCT",
                                    "sk": f"PROD#{product['id']}",
                                    **product,
                                }
                            )
                        )
                        seeded_products += 1
                self.save_catalog_snapshot(products)

            seeded_users = 0
            with self._app_table.batch_writer() as batch:
                for user in users:
                    if reset or self.get_user_by_username(user["username"]) is None:
                        batch.put_item(
                            Item=native_to_dynamodb(
                                {
                                    "pk": f"USER#{user['username']}",
                                    "sk": "PROFILE",
                                    **user,
                                }
                            )
                        )
                        seeded_users += 1

            cfg = self.get_config(workload_id)
            if reset or cfg.version == 0:
                self.update_config(
                    workload_id,
                    expected_version=cfg.version,
                    fault_delay_ms=0,
                    degraded_mode=False,
                )
        except (self._ClientError, self._BotoCoreError) as exc:
            raise self._translate_error(exc, "seed") from exc

        return {"products": seeded_products, "users": seeded_users}

    @staticmethod
    def _strip_keys(item: dict[str, Any]) -> dict[str, Any]:
        return {k: v for k, v in item.items() if k not in {"pk", "sk"}}


class LocalSQLiteRepository:
    """Thread-safe local SQLite repository mirroring the DynamoDB key schema."""

    def __init__(self, db_path: str) -> None:
        self.db_path = db_path
        if db_path != ":memory:":
            Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            self._conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS app_items (
                    pk TEXT NOT NULL,
                    sk TEXT NOT NULL,
                    data_json TEXT NOT NULL,
                    PRIMARY KEY (pk, sk)
                );
                CREATE TABLE IF NOT EXISTS app_config (
                    workload_id TEXT PRIMARY KEY,
                    version INTEGER NOT NULL,
                    fault_delay_ms INTEGER NOT NULL,
                    degraded_mode INTEGER NOT NULL,
                    updated_at TEXT
                );
                """
            )
            self._conn.commit()

    @contextmanager
    def _tx(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            try:
                self._conn.execute("BEGIN IMMEDIATE")
                yield self._conn
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise

    def get_config(self, workload_id: str) -> RuntimeConfig:
        with self._lock:
            row = self._conn.execute(
                "SELECT workload_id, version, fault_delay_ms, degraded_mode, updated_at FROM app_config WHERE workload_id = ?",
                (workload_id,),
            ).fetchone()
            if not row:
                return RuntimeConfig(workload_id=workload_id, version=0, fault_delay_ms=0, degraded_mode=False)
            return RuntimeConfig(
                workload_id=str(row["workload_id"]),
                version=int(row["version"]),
                fault_delay_ms=int(row["fault_delay_ms"]),
                degraded_mode=bool(row["degraded_mode"]),
                updated_at=row["updated_at"],
            )

    def update_config(
        self,
        workload_id: str,
        *,
        expected_version: int,
        fault_delay_ms: int,
        degraded_mode: bool,
    ) -> RuntimeConfig:
        now_iso = utc_now_iso()
        new_version = expected_version + 1
        with self._tx() as conn:
            if expected_version == 0:
                existing = conn.execute(
                    "SELECT version FROM app_config WHERE workload_id = ?",
                    (workload_id,),
                ).fetchone()
                if existing is not None:
                    raise ConflictError(
                        f"Config version conflict; expected version {expected_version}",
                        error_code="config_version_conflict",
                    )
                conn.execute(
                    "INSERT INTO app_config (workload_id, version, fault_delay_ms, degraded_mode, updated_at) VALUES (?, ?, ?, ?, ?)",
                    (workload_id, new_version, int(fault_delay_ms), int(bool(degraded_mode)), now_iso),
                )
            else:
                cur = conn.execute(
                    """
                    UPDATE app_config
                    SET version = ?, fault_delay_ms = ?, degraded_mode = ?, updated_at = ?
                    WHERE workload_id = ? AND version = ?
                    """,
                    (new_version, int(fault_delay_ms), int(bool(degraded_mode)), now_iso, workload_id, expected_version),
                )
                if cur.rowcount == 0:
                    raise ConflictError(
                        f"Config version conflict; expected version {expected_version}",
                        error_code="config_version_conflict",
                    )
        return RuntimeConfig(
            workload_id=workload_id,
            version=new_version,
            fault_delay_ms=int(fault_delay_ms),
            degraded_mode=bool(degraded_mode),
            updated_at=now_iso,
        )

    def list_products_live(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT data_json FROM app_items WHERE pk = 'PRODUCT' AND sk LIKE 'PROD#%'",
            ).fetchall()
            products = [json.loads(r["data_json"]) for r in rows]
            return sorted(products, key=lambda p: p.get("name", ""))

    def get_product_live(self, product_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT data_json FROM app_items WHERE pk = 'PRODUCT' AND sk = ?",
                (f"PROD#{product_id}",),
            ).fetchone()
            return json.loads(row["data_json"]) if row else None

    def get_products_by_ids_live(self, product_ids: list[str]) -> dict[str, dict[str, Any]]:
        result: dict[str, dict[str, Any]] = {}
        for pid in dict.fromkeys(product_ids):
            prod = self.get_product_live(pid)
            if prod is not None:
                result[pid] = prod
        return result

    def get_catalog_snapshot(self) -> tuple[list[dict[str, Any]], float] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT data_json FROM app_items WHERE pk = 'CACHE#CATALOG' AND sk = 'SNAPSHOT'",
            ).fetchone()
            if not row:
                return None
            payload = json.loads(row["data_json"])
            return payload.get("items", []), float(payload.get("cached_at_epoch", 0))

    def save_catalog_snapshot(self, products: list[dict[str, Any]]) -> None:
        payload = {
            "items": products,
            "item_count": len(products),
            "cached_at": utc_now_iso(),
            "cached_at_epoch": int(time.time()),
        }
        with self._tx() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO app_items (pk, sk, data_json) VALUES (?, ?, ?)",
                ("CACHE#CATALOG", "SNAPSHOT", json.dumps(payload)),
            )

    def get_user_by_username(self, username: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT data_json FROM app_items WHERE pk = ? AND sk = 'PROFILE'",
                (f"USER#{username}",),
            ).fetchone()
            return json.loads(row["data_json"]) if row else None

    def create_session(self, session: SessionRecord, token_digest: str) -> None:
        payload = {
            "session_id": session.session_id,
            "user_id": session.user_id,
            "username": session.username,
            "display_name": session.display_name,
            "expires_at": session.expires_at,
            "ttl_epoch": int(session.ttl_epoch),
        }
        with self._tx() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO app_items (pk, sk, data_json) VALUES (?, ?, ?)",
                (f"SESSION#{token_digest}", "META", json.dumps(payload)),
            )

    def get_session_by_token_digest(self, token_digest: str) -> SessionRecord | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT data_json FROM app_items WHERE pk = ? AND sk = 'META'",
                (f"SESSION#{token_digest}",),
            ).fetchone()
            if not row:
                return None
            payload = json.loads(row["data_json"])
            return SessionRecord(
                session_id=str(payload["session_id"]),
                user_id=str(payload["user_id"]),
                username=str(payload["username"]),
                display_name=str(payload["display_name"]),
                expires_at=str(payload["expires_at"]),
                ttl_epoch=int(payload.get("ttl_epoch", 0)),
            )

    def get_cart_items(self, session_id: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT data_json FROM app_items WHERE pk = ? AND sk LIKE 'ITEM#%'",
                (f"CART#{session_id}",),
            ).fetchall()
            return [json.loads(r["data_json"]) for r in rows]

    def upsert_cart_item(
        self,
        session_id: str,
        product_id: str,
        quantity: int,
        ttl_epoch: int,
    ) -> None:
        pk = f"CART#{session_id}"
        sk = f"ITEM#{product_id}"
        with self._tx() as conn:
            if quantity <= 0:
                conn.execute("DELETE FROM app_items WHERE pk = ? AND sk = ?", (pk, sk))
                return
            payload = {
                "session_id": session_id,
                "product_id": product_id,
                "quantity": int(quantity),
                "updated_at": utc_now_iso(),
                "ttl_epoch": int(ttl_epoch),
            }
            conn.execute(
                "INSERT OR REPLACE INTO app_items (pk, sk, data_json) VALUES (?, ?, ?)",
                (pk, sk, json.dumps(payload)),
            )

    def clear_cart(self, session_id: str) -> None:
        with self._tx() as conn:
            conn.execute("DELETE FROM app_items WHERE pk = ? AND sk LIKE 'ITEM#%'", (f"CART#{session_id}",))

    def checkout_decrement_and_record_order(
        self,
        *,
        session_id: str,
        line_items: list[dict[str, Any]],
        order_record: dict[str, Any],
        ttl_epoch: int,
    ) -> None:
        now_iso = utc_now_iso()
        with self._tx() as conn:
            updated_products: list[tuple[str, dict[str, Any]]] = []
            for line in line_items:
                pid = str(line["product_id"])
                qty = int(line["quantity"])
                row = conn.execute(
                    "SELECT data_json FROM app_items WHERE pk = 'PRODUCT' AND sk = ?",
                    (f"PROD#{pid}",),
                ).fetchone()
                if not row:
                    raise ConflictError("Product no longer exists", error_code="insufficient_stock")
                prod = json.loads(row["data_json"])
                available = int(prod.get("stock_available", 0))
                if available < qty:
                    raise ConflictError(
                        f"Insufficient authoritative stock for {prod.get('name', pid)}",
                        error_code="insufficient_stock",
                    )
                prod["stock_available"] = available - qty
                prod["updated_at"] = now_iso
                updated_products.append((f"PROD#{pid}", prod))

            for sk, prod in updated_products:
                conn.execute(
                    "INSERT OR REPLACE INTO app_items (pk, sk, data_json) VALUES ('PRODUCT', ?, ?)",
                    (sk, json.dumps(prod)),
                )

            order_payload = {**order_record, "ttl_epoch": int(ttl_epoch)}
            conn.execute(
                "INSERT OR REPLACE INTO app_items (pk, sk, data_json) VALUES (?, 'META', ?)",
                (f"ORDER#{order_record['order_id']}", json.dumps(order_payload)),
            )
            conn.execute("DELETE FROM app_items WHERE pk = ? AND sk LIKE 'ITEM#%'", (f"CART#{session_id}",))

    def seed(
        self,
        *,
        products: list[dict[str, Any]],
        users: list[dict[str, Any]],
        workload_id: str,
        reset: bool = False,
    ) -> dict[str, int]:
        with self._tx() as conn:
            existing_count = conn.execute(
                "SELECT COUNT(*) FROM app_items WHERE pk = 'PRODUCT' AND sk LIKE 'PROD#%'",
            ).fetchone()[0]
            seeded_products = 0
            if reset or existing_count == 0:
                if reset:
                    conn.execute("DELETE FROM app_items WHERE pk = 'PRODUCT'")
                for product in products:
                    conn.execute(
                        "INSERT OR REPLACE INTO app_items (pk, sk, data_json) VALUES ('PRODUCT', ?, ?)",
                        (f"PROD#{product['id']}", json.dumps(product)),
                    )
                    seeded_products += 1
                snapshot_payload = {
                    "items": products,
                    "item_count": len(products),
                    "cached_at": utc_now_iso(),
                    "cached_at_epoch": int(time.time()),
                }
                conn.execute(
                    "INSERT OR REPLACE INTO app_items (pk, sk, data_json) VALUES ('CACHE#CATALOG', 'SNAPSHOT', ?)",
                    (json.dumps(snapshot_payload),),
                )

            seeded_users = 0
            for user in users:
                pk = f"USER#{user['username']}"
                existing_user = conn.execute(
                    "SELECT 1 FROM app_items WHERE pk = ? AND sk = 'PROFILE'",
                    (pk,),
                ).fetchone()
                if reset or existing_user is None:
                    conn.execute(
                        "INSERT OR REPLACE INTO app_items (pk, sk, data_json) VALUES (?, 'PROFILE', ?)",
                        (pk, json.dumps(user)),
                    )
                    seeded_users += 1

        cfg = self.get_config(workload_id)
        if reset or cfg.version == 0:
            self.update_config(
                workload_id,
                expected_version=cfg.version,
                fault_delay_ms=0,
                degraded_mode=False,
            )

        return {"products": seeded_products, "users": seeded_users}
