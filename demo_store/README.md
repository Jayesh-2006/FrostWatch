# Frosty Finds — Protected Demo E-Commerce Storefront

Frosty Finds is the standalone, replaceable demo e-commerce application built for **Frostwatch** (Winter Hacks 2026) under [docs/DEMO_APP_CONTRACT.md](../docs/DEMO_APP_CONTRACT.md). It is completely independent of the Frostwatch engine (`frostwatch/`), infrastructure (`infrastructure/`), simulator (`simulator/`), and operator dashboard (`dashboard/`).

---

## 1. Directory Layout

```text
demo_store/
  .gitignore
  README.md
  backend/
    requirements.txt
    .env.example
    app/
      __init__.py
      cli.py            # Deterministic DB/local seeding & conditional config CLI
      config.py         # Environment variable configuration loader
      handler.py        # AWS Lambda proxy integration entrypoint: app.handler.lambda_handler
      local_server.py   # Local stdlib HTTP server wrapping the Lambda handler
      models.py         # Domain errors, PBKDF2 hashing, Decimal/UTC helpers
      repository.py     # DynamoDBRepository (boto3) + LocalSQLiteRepository
      seed_data.py      # Synthetic winter catalog (8 items) & hashed fixture customers (4 users)
      service.py        # Store business logic, catalog snapshot cache, bounded fault delay
      telemetry.py      # Structured JSON stdout logger (event_type="request", schema_version=1)
    tests/
      __init__.py
      test_api_contract.py
  frontend/
    .env.example
    index.html
    package.json
    postcss.config.js
    tailwind.config.js
    tsconfig.json
    vite.config.ts
    public/
      images/           # Self-contained winter product & hero imagery (.jpg)
    src/
      App.tsx
      api.ts
      index.css
      main.tsx
      types.ts
      vite-env.d.ts
      components/
        CartDrawer.tsx
        LoginModal.tsx
        ProductCard.tsx
        ProductDetailModal.tsx
```

---

## 2. AWS Lambda Deployment Integration (For Codex)

- **Code root**: `demo_store/backend/`
- **Handler**: `app.handler.lambda_handler`
- **Runtime**: Python 3.10 / 3.11 / 3.12 (`boto3` is included in AWS Lambda Python runtimes; `requirements.txt` pins `boto3>=1.34.0,<2.0.0` for packaging parity).
- **API Gateway integration**: REST API Lambda Proxy Integration (`ANY /{proxy+}` or explicit route methods listed below, plus `OPTIONS` CORS handling).
  - `handler.py` supports both API Gateway REST v1 proxy events (including automatic stage-prefix stripping when `requestContext.stage` is present) and HTTP API v2 fallback shape, plus base64-encoded JSON bodies.
- **Required IAM permissions for the Store Lambda execution role**:
  - `dynamodb:GetItem`, `dynamodb:PutItem`, `dynamodb:UpdateItem`, `dynamodb:DeleteItem`, `dynamodb:Query`, `dynamodb:BatchWriteItem` on `APP_TABLE_NAME`
  - `dynamodb:GetItem` on `APP_CONFIG_TABLE_NAME` (read-only for Lambda runtime; `PutItem` needed only when running the seed CLI against DynamoDB)
  - Standard CloudWatch Logs permissions (`logs:CreateLogGroup`, `logs:CreateLogStream`, `logs:PutLogEvents`)

### DynamoDB Physical Key Schema

#### Application Table (`APP_TABLE_NAME`)
- **Partition Key**: `pk` (`S`)
- **Sort Key**: `sk` (`S`)
- **Optional TTL attribute**: `ttl_epoch` (`N`, Unix epoch seconds on sessions, carts, and simulated orders)

| Record Type | `pk` | `sk` | Notes |
|---|---|---|---|
| Catalog Product | `PRODUCT` | `PROD#<product_id>` | Listed via `Query` on `pk="PRODUCT"` + `begins_with(sk, "PROD#")` (no table scan). |
| Safe Catalog Cache | `CACHE#CATALOG` | `SNAPSHOT` | Separate item holding `items`, `item_count`, `cached_at`, `cached_at_epoch`. Refreshed on live `GET /products` & during seed. |
| Synthetic User | `USER#<username>` | `PROFILE` | Stores PBKDF2-HMAC-SHA256 `password_salt` + `password_hash` only; never plaintext passwords. |
| Synthetic Session | `SESSION#<sha256_token>` | `META` | Stores `session_id` (`sess_<12hex>`), `user_id`, `username`, `display_name`, `expires_at`, `ttl_epoch`. |
| Shopping Cart Line | `CART#<session_id>` | `ITEM#<product_id>` | Queried by `pk="CART#<session_id>"`. |
| Simulated Order | `ORDER#<order_id>` | `META` | Created after conditional live `stock_available` decrement (`Attr("stock_available").gte(qty)`). |

#### Configuration Table (`APP_CONFIG_TABLE_NAME`)
- **Partition Key**: `workload_id` (`S`, matches `WORKLOAD_ID`)
- **Attributes**:
  - `workload_id` (`S`)
  - `version` (`N`, integer starting at `1`)
  - `fault_delay_ms` (`N`, integer `0..MAX_FAULT_DELAY_MS`, default `0`)
  - `degraded_mode` (`BOOL`, default `false`)
  - `updated_at` (`S`, UTC ISO-8601)
- **Conditional updates**: Writes MUST assert `Attr("version").eq(expected_version)` (or `Attr("workload_id").not_exists()` for `expected_version == 0`) and increment `version`.

---

## 3. Environment Variables

### Backend (`demo_store/backend`)

| Variable | Default | Required (AWS) | Description |
|---|---|---|---|
| `WORKLOAD_ID` | `frosty-finds` | Yes | Workload ID logged in telemetry and used to key `APP_CONFIG_TABLE_NAME`. |
| `STORAGE_BACKEND` | auto (`dynamodb` if `APP_TABLE_NAME` set, else `local`) | Recommended | Set `dynamodb` in AWS Lambda, `local` for SQLite dev. |
| `APP_TABLE_NAME` | `""` | Yes (DynamoDB) | DynamoDB application table name. |
| `APP_CONFIG_TABLE_NAME` | `""` | Yes (DynamoDB) | DynamoDB config table name. |
| `AWS_REGION` | runtime default | Optional | AWS Region (e.g., `ap-southeast-2`). |
| `LOCAL_DB_PATH` | `demo_store/backend/.local_store.db` | No | SQLite file path for local backend development. |
| `AUTO_SEED_LOCAL` | `true` | No | Auto-seeds SQLite on startup if catalog is empty. |
| `CORS_ALLOWED_ORIGINS` | `*` | Recommended | Comma-separated storefront origins (e.g., `https://main.xxx.amplifyapp.com`). |
| `CONFIG_CACHE_TTL_SECONDS` | `1.0` | No | Bounded in-process TTL cache for config flag reads at request boundaries (`0` disables caching). |
| `CATALOG_CACHE_MAX_AGE_SECONDS` | `3600` | No | Maximum acceptable age of `CACHE#CATALOG` snapshot when `degraded_mode=true`; older snapshots return `503`. |
| `DEPENDENCY_TIMEOUT_MS` | `3000` | No | Simulated dependency timeout threshold. When `fault_delay_ms > DEPENDENCY_TIMEOUT_MS`, live catalog/inventory reads sleep `DEPENDENCY_TIMEOUT_MS` and return `503 dependency_timeout`. |
| `MAX_FAULT_DELAY_MS` | `10000` | No | Hard safety ceiling on injected delay in milliseconds. |
| `SESSION_TTL_SECONDS` | `86400` | No | Synthetic bearer token lifetime in seconds. |
| `ALLOW_DEMO_CLIENT_ID_HEADER` | `true` | No | Parses validated `X-Demo-Client-ID` (`^[A-Za-z0-9._:-]{1,64}$`) into `client_id` telemetry. Never used for auth or IP trust. |
| `ENABLE_DEV_CONFIG_API` | `false` | Must be `false` in prod | When `true` and `DEV_CONTROL_TOKEN` is set, exposes `/_dev/config` protected by `X-Dev-Control-Token`. Public API returns `404` when `false`. |
| `DEV_CONTROL_TOKEN` | `""` | Only if dev API enabled | Secret token checked via constant-time compare for `/_dev/config`. |
| `ENABLE_DEV_DIAGNOSTICS` | `false` | Must be `false` in prod | Emits separate `event_type="dev_diagnostic"` log lines with `raw_db_latency_ms`/`fault_injected`. Never added to `event_type="request"`. |

### Frontend (`demo_store/frontend`)

| Variable | Default | Description |
|---|---|---|
| `VITE_API_BASE_URL` | `http://127.0.0.1:8000` | Base URL for the backend REST API (no trailing slash). |

---

## 4. Seeding & Fixture Accounts

### Seed Command

Run from `demo_store/backend/`:

```powershell
# Local SQLite seed (automatic on server start, or explicit reset):
python -m app.cli seed --reset

# DynamoDB seed after Codex provisions APP_TABLE_NAME and APP_CONFIG_TABLE_NAME:
$env:STORAGE_BACKEND = "dynamodb"
$env:WORKLOAD_ID = "frosty-finds"
$env:APP_TABLE_NAME = "<your-app-table>"
$env:APP_CONFIG_TABLE_NAME = "<your-config-table>"
$env:AWS_REGION = "ap-southeast-2"
python -m app.cli seed
```

### Synthetic Fixture Customer Accounts (Test-Only)

| Username | Password | Display Name | User ID |
|---|---|---|---|
| `clara.winter` | `frost-demo-clara` | Clara Frost | `usr_clara` |
| `rohan.snow` | `frost-demo-rohan` | Rohan Verma | `usr_rohan` |
| `shopper1` | `frost-demo-shopper` | Demo Shopper | `usr_shopper1` |
| `meera.owner` | `frost-demo-meera` | Meera Nair | `usr_meera` |

### Seeded Product IDs

`merino-cable-scarf`, `fairisle-wool-sweater`, `pinecone-waxed-parka`, `shearling-field-mittens`, `cedar-hearth-candle`, `tartan-lambswool-throw`, `enamel-campfire-mug`, `solstice-gift-hamper`.

---

## 5. Local Execution & Frontend Build

### Run Backend Locally

```powershell
cd demo_store/backend
python -m app.local_server --host 127.0.0.1 --port 8000
```

### Run Frontend Locally

```powershell
cd demo_store/frontend
npm install
npm run dev
```

### Production Frontend Build

```powershell
cd demo_store/frontend
# Configure VITE_API_BASE_URL for the deployed API Gateway stage before building:
$env:VITE_API_BASE_URL = "https://<api-id>.execute-api.ap-southeast-2.amazonaws.com/prod"
npm run build
# Output bundle is emitted to demo_store/frontend/dist/
```

---

## 6. Business HTTP Contract & Examples

All error responses follow:

```json
{
  "error": "invalid_credentials",
  "message": "Invalid username or password",
  "request_id": "req-123"
}
```

### `GET /health`
```json
{"ok": true, "workload_id": "frosty-finds", "degraded_mode": false}
```

### `GET /products` (optional `?category=...&q=...`)
```json
{
  "products": [
    {
      "id": "merino-cable-scarf",
      "name": "Alpine Merino Cable Scarf",
      "subtitle": "Extra-fine 100% Australian merino wool",
      "category": "Knitwear",
      "price_minor": 4800,
      "currency": "USD",
      "description": "Knit in small winter batches using lofty three-ply merino yarn...",
      "badge": "Best Seller",
      "image_url": "/images/merino-cable-scarf.jpg",
      "highlights": ["190 cm x 32 cm generous wrap sizing", "..."],
      "stock_available": 320,
      "updated_at": "2026-12-17T09:30:00Z"
    }
  ],
  "stale": false,
  "cache_age_seconds": null
}
```
When `degraded_mode=true`, returns `"stale": true` and `"cache_age_seconds": <float>`.

### `GET /products/{id}`
Returns `200` `{"product": {...}, "stale": bool, "cache_age_seconds": number|null}` or `404` `{"error": "product_not_found", ...}`.

### `POST /login`
Request:
```json
{"username": "clara.winter", "password": "frost-demo-clara"}
```
Response (`200`):
```json
{
  "token": "ff_tok_...",
  "token_type": "Bearer",
  "expires_at": "2026-12-18T09:30:00Z",
  "user": {"id": "usr_clara", "username": "clara.winter", "display_name": "Clara Frost"}
}
```
Invalid credentials return `401` `{"error": "invalid_credentials", ...}`.

### `POST /cart` (Requires `Authorization: Bearer <token>`)
Request (`mode` defaults to `"add"`, or `"set"` for exact quantity):
```json
{"product_id": "merino-cable-scarf", "quantity": 2}
```
Response (`200`):
```json
{
  "cart": {
    "session_id": "sess_a1b2c3d4e5f6",
    "items": [
      {
        "product_id": "merino-cable-scarf",
        "name": "Alpine Merino Cable Scarf",
        "price_minor": 4800,
        "currency": "USD",
        "quantity": 2,
        "line_total_minor": 9600,
        "stock_available": 320,
        "image_url": "/images/merino-cable-scarf.jpg"
      }
    ],
    "item_count": 2,
    "subtotal_minor": 9600,
    "currency": "USD"
  },
  "message": "Cart updated"
}
```
Also supports `GET /cart`, `DELETE /cart/{product_id}`, and `DELETE /cart`.

### `POST /checkout` (Requires `Authorization: Bearer <token>`)
Request: `{}` (uses current session cart) or optional `{"items": [{"product_id": "...", "quantity": 1}]}`.
Response (`200`):
```json
{
  "order": {
    "order_id": "ord_4f8a19c20b11",
    "status": "confirmed",
    "simulated": true,
    "items": [
      {
        "product_id": "merino-cable-scarf",
        "name": "Alpine Merino Cable Scarf",
        "quantity": 2,
        "unit_price_minor": 4800,
        "line_total_minor": 9600,
        "currency": "USD"
      }
    ],
    "subtotal_minor": 9600,
    "currency": "USD",
    "created_at": "2026-12-17T09:32:10Z"
  },
  "request_id": "req-checkout-1"
}
```
When the authoritative repository times out (`fault_delay_ms > DEPENDENCY_TIMEOUT_MS`) or fails, returns `503` `{"error": "dependency_timeout", ...}` and never approves checkout from cached stock.

---

## 7. Telemetry & Configuration Integration

### Structured Request Log Event
Every handled request (excluding `OPTIONS` CORS preflight) emits one single-line JSON record to `stdout` (`frosty_finds.telemetry`):

```json
{
  "event_type": "request",
  "schema_version": 1,
  "workload_id": "frosty-finds",
  "request_id": "req-catalog-1",
  "gateway_request_id": "c6af9ac6-7b61-11e6-9a41-93e8deadbeef",
  "timestamp": "2026-12-17T09:30:00.123456Z",
  "route_group": "catalog",
  "method": "GET",
  "status": 200,
  "latency_ms": 14.218,
  "dependency_latency_ms": 13.802,
  "dependency_error": false,
  "client_id": "sim-client-42",
  "session_id": "sess_a1b2c3d4e5f6",
  "login_success": null,
  "cart_added": false,
  "checkout_completed": false,
  "degraded_mode": false,
  "cache_age_seconds": null
}
```

- `gateway_request_id` captures API Gateway's `requestContext.extendedRequestId` / `requestContext.requestId` (or `context.aws_request_id`) separately from `X-Request-Id` so Frostwatch correlates application logs with AWS WAF logs even when callers provide a custom `X-Request-Id`.
- Timings are measured with `time.perf_counter()` (monotonic high-resolution clock).
- `route_group` values: `health`, `catalog`, `login`, `cart`, `checkout`, `dev_config`, `unknown`.
- Never logs passwords, bearer tokens, raw cookies, query strings, headers, bodies, PII, or attacker/genuine labels.
- `event_type="request"` never includes a `fault_injected` label; `dependency_latency_ms` reflects observed DB + controlled delay time.

### Controlled Fault Injection & Degraded Mode CLI
Codex writes `APP_CONFIG_TABLE_NAME` directly via conditional version updates, or uses `app.cli`:

```powershell
python -m app.cli get-config
python -m app.cli set-config --fault-delay-ms 1500 --degraded-mode false --expected-version 1
python -m app.cli set-config --fault-delay-ms 1500 --degraded-mode true --expected-version 2
```

- Fault injection affects the live catalog/inventory read path (`GET /products`, `GET /products/{id}` when `degraded_mode=false`, and live stock lookups on `POST /cart` and `POST /checkout`), **not** config reads or `CACHE#CATALOG` snapshot reads.
- `CONFIG_CACHE_TTL_SECONDS` defaults to `1.0` second; config changes propagate across warm Lambda containers within ~1 second.

---

## 8. Smoke Tests & Known Limitations

### Observed Local Verification Results (2026-12-17)

1. **Backend Unit & Contract Suite (`python -m unittest discover -s tests -v` in `demo_store/backend`)**:
   - **7/7 tests passed** in 2.564s (`OK`), covering:
     - `GET /health` + `X-Request-Id` echo + CORS origin validation + `X-Demo-Client-ID` sanitization
     - `GET /products` + stage-prefixed `/prod/products` + `GET /products/{id}` + `404` `{error, message, request_id}`
     - `POST /login` (invalid `401` and valid `200`), `POST /cart`, `POST /checkout` stock decrement + empty cart `400`, verifying passwords and bearer tokens never appear in emitted telemetry logs
     - Controlled `fault_delay_ms`, `degraded_mode=true` serving `CACHE#CATALOG` snapshot (`stale: true`), and authoritative `POST /checkout` timing out (`503 dependency_timeout`) with `session_id` preserved in logs
     - Expired `CACHE#CATALOG` snapshot failing closed (`503 catalog_cache_expired`)
     - Protected `/_dev/config` disabled by default (`404`), token-gated (`403` without `X-Dev-Control-Token`), and conditional version conflict (`409`)
     - `DynamoDBRepository` seeding, conditional config version writes, `Decimal` conversion, and compensating stock rollback via an in-memory `boto3` DynamoDB table double
2. **CLI & Live Local HTTP Smoke Probe (`app.cli` + `app.local_server`)**:
   - `python -m app.cli seed --reset` seeded `8` products and `4` synthetic users into local SQLite and created config `version: 1`.
   - `python -m app.cli set-config` verified conditional config version increments (`v1 -> v2 -> v3`).
   - Live HTTP requests verified `200` on `/health`, `/products`, `/products/merino-cable-scarf`, `401` on bad login, `200` on valid login (`clara.winter`), `200` on `/cart` (`2` items, `9600` minor), `200` on `/checkout` (`ord_5aa17116893b`, `confirmed`), `200` on `/_dev/config`, `200 stale=true` on degraded `/products`, and `503 dependency_timeout` on checkout when `fault_delay_ms=400 > DEPENDENCY_TIMEOUT_MS=200`.
3. **Frontend Production Build (`npm run build` -> `tsc -b && vite build` in `demo_store/frontend`)**:
   - `1582 modules transformed`, built in `16.31s` with zero TypeScript/Vite errors:
     - `dist/index.html` (`0.87 kB`)
     - `dist/assets/index-DCUuOKcN.css` (`23.46 kB`)
     - `dist/assets/index-BpDUxbf2.js` (`194.04 kB`)
   - Live HTTP check against `vite preview` (`127.0.0.1:4173`) + backend (`127.0.0.1:8000`) verified `200` on built JS/CSS bundles, all 9 `/images/*.jpg` assets, and `204` CORS preflight.

### Known Limitations & Integration Notes

- **DynamoDB & AWS Integration Pending Codex Deploy**: Local Python 3.10 environment does not have `boto3` installed globally; `DynamoDBRepository` was verified against a fake `boto3` table/condition stub rather than a live AWS DynamoDB table. Codex should run `python -m app.cli seed` and verify live AWS execution after stack deployment.
- **Live Browser Automation Not Connected**: Headless/Chrome DevTools remote debugging (`DevToolsActivePort`) was unavailable in this environment, so interactive browser DOM click-through could not run automatically; TypeScript compilation, Vite bundle generation, HTTP static/image serving, and backend API flows were all verified directly.
- **Simulated Checkout & Synthetic Identity**: All payments, orders, customer accounts, and `X-Demo-Client-ID` traffic labels are synthetic demo fixtures with no real payment processing or production identity assertions.
- **Config Cache Propagation Delay**: Because `CONFIG_CACHE_TTL_SECONDS` defaults to `1.0`s, toggling `fault_delay_ms` or `degraded_mode` in `APP_CONFIG_TABLE_NAME` can take up to ~1s to propagate in warm Lambda containers (`0` disables in-process caching).
- **Single-Account Seeded Stock**: Seeded quantities (`25`–`320`) assume bounded demo/simulator volume; run `python -m app.cli seed --reset` between repeated full-volume evaluation runs.

