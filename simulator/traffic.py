"""Duration-based traffic against the registered synthetic storefront."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import json
import random
import re
from time import monotonic, sleep
from urllib.parse import quote, urlsplit
from uuid import uuid4

import urllib3


INTENSITIES = {"moderate": (1, 4), "high": (2, 8), "severe": (3, 12), "extreme": (4, 16)}
SCENARIOS = ("normal", "flash", "flood", "scrape", "login_abuse", "checkout_abuse", "slow", "burst", "mixed")
MAX_DURATION = 360
DEFAULT_DURATION = 180
# Public synthetic fixture documented in demo_store/README.md.
SHOPPER = {"username": "shopper1", "password": "frost-demo-shopper"}


@dataclass
class Shopper:
    client: str
    step: int = 0
    token: str | None = None
    product: str | None = None


@dataclass
class Request:
    group: str
    method: str = "GET"
    suffix: str = ""
    body: dict | None = None
    token: str | None = None
    expected: tuple[int, ...] = (200,)
    shopper: Shopper | None = None


class Traffic:
    def __init__(self, scenario, seed):
        self.scenario = scenario
        self.rng = random.Random(seed)
        self.prefix = "fw-" + uuid4().hex[:10]
        self.shoppers = [Shopper(f"{self.prefix}-shop-{i}") for i in range(64 if scenario == "flash" else 24)]
        self.available = list(self.shoppers)
        self.checkout_actor = Shopper(self.prefix + "-checkout")
        self.checkout_login_pending = False
        self.products = []
        self.index = 0

    def rate(self, elapsed, target):
        if self.scenario == "flash":
            return max(1, target * min(1, .4 + elapsed / 25))
        if self.scenario == "burst":
            return target if elapsed % 30 < 20 else max(.25, target / 4)
        return target

    def shopping(self):
        if not self.available:
            return self.prefix + "-browse", Request("catalog")
        shopper = self.available.pop(0)
        step = shopper.step
        if step == 0 or not self.products:
            request = Request("catalog")
        elif step in (1, 2):
            shopper.product = self.rng.choice(self.products)
            request = Request("catalog", suffix="/" + quote(shopper.product, safe=""))
        elif step == 3:
            request = Request("login", "POST", body=SHOPPER)
        elif step == 4 and shopper.token and shopper.product:
            request = Request("cart", "POST", body={"product_id": shopper.product, "quantity": 1, "mode": "set"},
                              token=shopper.token, expected=(200, 409))
        elif step == 5 and shopper.token:
            request = Request("cart", token=shopper.token)
        elif step == 6 and shopper.token:
            request = Request("cart", "DELETE", token=shopper.token)
        else:
            request = Request("catalog")
        request.shopper = shopper
        return shopper.client, request

    def next(self):
        self.index += 1
        scenario = self.scenario
        # Retain a legitimate cohort in every abuse scenario.
        if scenario == "mixed":
            scenario = ("flood", "scrape", "login_abuse", "scrape", "normal")[self.index % 5]
        elif scenario in {"flood", "scrape", "login_abuse", "checkout_abuse", "burst"} and self.index % 5 == 0:
            scenario = "normal"
        if scenario in {"normal", "flash"}:
            return self.shopping()
        if scenario == "slow":
            if self.index % 10 == 0:
                return self.shopping()
            return f"{self.prefix}-slow-{self.index % 24}", Request("catalog")
        client = self.prefix + "-bot-" + str(self.index % 2)
        if scenario == "scrape":
            suffix = "/" + quote(self.products[self.index % len(self.products)], safe="") if self.products and self.index % 5 else ""
            # One concentrated crawler is distinguishable from ordinary shoppers.
            return self.prefix + "-crawler", Request("catalog", suffix=suffix, expected=(200, 403, 429))
        if scenario == "checkout_abuse":
            # Authenticate once with a fixture user, then send invalid quantities.
            # Invalid requests cannot create orders or consume inventory.
            actor = self.checkout_actor
            if not actor.token and not self.checkout_login_pending:
                self.checkout_login_pending = True
                return actor.client, Request("login", "POST", body=SHOPPER, shopper=actor)
            return actor.client, Request("checkout", "POST",
                                         body={"items": [{"product_id": "invalid-demo-item", "quantity": 0}]},
                                         token=actor.token, expected=(400, 401, 403, 429))
        if scenario == "flood" and self.index % 4 == 0:
            return client, Request("catalog", expected=(200, 403, 429))
        if scenario == "burst" and self.index % 3 == 0:
            return client, Request("catalog", expected=(200, 403, 429))
        username = "fw-invalid-" + (str(self.index % 8) if scenario == "login_abuse" else str(self.index))
        return client, Request("login", "POST", body={"username": username, "password": "invalid-demo-password"},
                               expected=(401, 403, 429))

    def receive(self, request, status, body):
        if status == 200 and isinstance(body, dict):
            if request.group == "catalog" and not request.suffix:
                items = body.get("products", [])
                if isinstance(items, list):
                    self.products = [item["id"] for item in items if isinstance(item, dict)
                                     and isinstance(item.get("id"), str)
                                     and re.fullmatch(r"[A-Za-z0-9_-]{1,80}", item["id"])]
            if request.shopper and request.group == "login":
                token = body.get("token")
                if isinstance(token, str) and 0 < len(token) <= 1024:
                    request.shopper.token = token
        shopper = request.shopper
        if shopper is self.checkout_actor:
            self.checkout_login_pending = False
        elif shopper:
            shopper.step = (shopper.step + 1) % 7
            if shopper.step == 0:
                shopper.token = None
            self.available.append(shopper)


def run_traffic(base, workload, settings, *, stopped, on_progress):
    """One rate-limited producer, bounded in-flight IO, and periodic control checks."""
    parsed = urlsplit(base)
    if parsed.scheme != "https" or not parsed.hostname or parsed.query or parsed.fragment or parsed.username:
        raise ValueError("invalid_registered_workload_url")
    if any(not re.fullmatch(r"/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*", path) for path in workload.routes.values()):
        raise ValueError("invalid_registered_route")
    traffic = Traffic(settings["scenario"], seed=7)
    concurrency = int(settings["concurrency"])
    pool = urllib3.PoolManager(num_pools=1, maxsize=concurrency, block=True,
                               timeout=urllib3.Timeout(connect=2, read=5, total=7), retries=False)
    def send(client, request):
        headers = {"X-Demo-Client-ID": client, "User-Agent": "Frostwatch-Simulator/2", "Accept": "application/json"}
        if request.token:
            headers["Authorization"] = "Bearer " + request.token
        if request.body is not None:
            headers["Content-Type"] = "application/json"
        try:
            reply = pool.request(request.method, base.rstrip("/") + workload.routes[request.group] + request.suffix,
                                 body=json.dumps(request.body).encode() if request.body is not None else None,
                                 headers=headers, redirect=False)
            try:
                body = json.loads(reply.data) if reply.status == 200 else None
            except (ValueError, UnicodeError):
                body = None
            return reply.status, body
        except (urllib3.exceptions.HTTPError, OSError):
            return None, None

    pending = {}
    started = monotonic()
    next_send = started
    next_control = started
    attempted = completed = failed = 0
    statuses = Counter()
    reason = None

    def progress():
        elapsed_ms = int((monotonic() - started) * 1000)
        return {"attempted_requests": attempted, "completed_requests": completed, "failed_requests": failed,
                "statuses": dict(statuses), "elapsed_seconds": elapsed_ms // 1000, "elapsed_ms": elapsed_ms}

    def collect():
        nonlocal completed, failed
        for future, request in list(pending.items()):
            if not future.done():
                continue
            status, body = future.result()
            completed += 1
            failed += status not in request.expected
            statuses[str(status)] += 1
            traffic.receive(request, status, body)
            del pending[future]

    try:
        with ThreadPoolExecutor(max_workers=concurrency) as executor:
            while True:
                collect()
                now = monotonic()
                elapsed = now - started
                if now >= next_control:
                    reason = reason or stopped()
                    on_progress(progress())
                    next_control = now + 1
                if not reason:
                    if attempted >= int(settings["requests"]):
                        reason = "request_limit"
                    elif elapsed >= int(settings["duration_seconds"]):
                        reason = "duration_elapsed"
                if reason and not pending:
                    break
                if not reason and now >= next_send and len(pending) < concurrency:
                    client, request = traffic.next()
                    pending[executor.submit(send, client, request)] = request
                    attempted += 1
                    next_send = now + 1 / traffic.rate(elapsed, int(settings["rps"]))
                sleep(.02)
    finally:
        pool.clear()
    return progress(), reason
