import json
from collections.abc import Callable
from time import monotonic
from typing import Literal

from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from strands import Agent, tool
from strands.hooks import AfterToolsEvent, BeforeModelCallEvent, BeforeToolsEvent, HookProvider, HookRegistry
from strands.models import BedrockModel
from strands.tools.executors import SequentialToolExecutor
from typing_extensions import NotRequired, TypedDict

from frostwatch.analyst import SYSTEM_PROMPT, fixed_support_constraints
from frostwatch.investigation import InvestigationEvidence

MODELS = {"micro": "amazon.nova-micro-v1:0", "lite": "amazon.nova-lite-v1:0"}
DEFAULT_MODEL = "micro"
MAX_ADAPTIVE_CALLS = 4
MAX_ADAPTIVE_TOOL_CALLS = 6
MAX_ADAPTIVE_OUTPUT_TOKENS = 1500
MAX_PROJECTED_INPUT_TOKENS = 8000
MAX_ADAPTIVE_SECONDS = 42
CALL_TIME_MARGIN = 12  # two-second connection and eight-second read timeout, plus overhead
RESERVATION_TIME_MARGIN = 16  # one bounded journal read and conditional write


IncidentType = Literal["bot_flood", "scraping", "slow_database", "genuine_surge"]
EvidenceRef = Literal["traffic", "login", "catalog"]


class HypothesisInput(TypedDict):
    type: IncidentType
    assessment: Literal["supported", "possible", "contradicted"]
    reason: str
    evidence_refs: list[EvidenceRef]


ANALYST_METRICS = {
    "traffic": ("requests", "distinct_clients", "client_coverage", "top_client_share", "cart_adds", "checkouts",
                "app_p95_ms", "error_5xx_rate", "waf_terminated"),
    "login": ("requests", "login_outcomes", "login_failures", "login_failure_rate", "distinct_clients",
              "top_two_client_share", "rapid_repeat_requests"),
    "catalog": ("requests", "distinct_clients", "client_coverage", "top_client_share", "top_two_client_share",
                "rapid_repeat_requests", "requests_from_failed_login_clients", "median_session_interval_s",
                "app_p95_ms", "dependency_p95_ms", "dependency_latency_n", "dependency_errors"),
}


class InferenceBudget(HookProvider):
    def __init__(self, max_calls=2, deadline=None, reserve: Callable[[], bool] | None = None,
                 call_margin=CALL_TIME_MARGIN):
        self.max_calls = max_calls
        self.deadline = deadline
        self.reserve = reserve
        self.call_margin = call_margin
        self.calls = 0
        self.transport_calls = 0
        self.blocked = None

    def register_hooks(self, registry: HookRegistry, **kwargs):
        registry.add_callback(BeforeModelCallEvent, self.consume)

    def consume(self, event: BeforeModelCallEvent):
        if self.calls >= self.max_calls:
            self.blocked = "model_call_budget"
        elif (self.deadline is not None and self.deadline - monotonic() <
              self.call_margin + (RESERVATION_TIME_MARGIN if self.reserve else 0)):
            self.blocked = "investigation_time_budget"
        elif (getattr(event, "projected_input_tokens", None) or 0) > MAX_PROJECTED_INPUT_TOKENS:
            self.blocked = "model_input_budget"
        elif self.reserve:
            try:
                if not self.reserve():
                    self.blocked = "daily_model_call_budget"
            except Exception:
                self.blocked = "model_budget_reservation_failed"
        if self.blocked:
            event.cancel = self.blocked
            return
        self.calls += 1
        if self.deadline is not None and self.deadline - monotonic() < self.call_margin:
            self.blocked = "investigation_time_budget"
            event.cancel = self.blocked

    def before_send(self, **kwargs):
        """Prevent hidden client/framework resends from using an unreserved call."""
        if self.transport_calls >= self.calls:
            self.blocked = "unreserved_model_request"
        elif self.deadline is not None and self.deadline - monotonic() < self.call_margin:
            self.blocked = "investigation_time_budget"
        if self.blocked:
            raise ValueError(self.blocked)
        self.transport_calls += 1


def _run_agent(model, budget, tools, system_prompt, prompt):
    events = model.client.meta.events if isinstance(model, BedrockModel) else None
    event_name = "before-send.bedrock-runtime.Converse"
    if events:
        events.register_first(event_name, budget.before_send, unique_id="frostwatch-call-budget")
    try:
        return Agent(model=model, tools=tools, system_prompt=system_prompt, hooks=[budget],
                     callback_handler=None, retry_strategy=None,
                     tool_executor=SequentialToolExecutor())(prompt)
    finally:
        if events:
            events.unregister(event_name, unique_id="frostwatch-call-budget")


class BedrockAnalyst:
    def __init__(self, session, model: str = DEFAULT_MODEL, *,
                 reserve: Callable[[], bool] | None = None, deadline: float | None = None):
        self.session = session
        self.model_id = MODELS[model]
        self.reserve = reserve
        self.deadline = deadline
        self.model = None
        self.blocker = None

    def __call__(self, blocks, usage):
        usage.update(model_id=self.model_id, strategy="fixed")
        if self.blocker:
            raise ValueError(self.blocker)
        started = monotonic()
        # Scheduled turns use the same bounded transport as the adaptive worker.
        budget = InferenceBudget(deadline=self.deadline, reserve=self.reserve)
        tool_reads = 0
        submissions = 0
        finding = None

        @tool
        def read_evidence() -> str:
            """Read aggregate traffic, login and catalog health evidence for the fixed incident window."""
            nonlocal tool_reads
            tool_reads += 1
            if tool_reads != 1:
                return "Evidence already provided. Call submit_finding."
            lines = ["Format: current vs baseline. null means unavailable. Fractions range from 0 to 1."]
            for block in blocks:
                lines.append(f"Evidence block: {block['id']}")
                current = block["metrics"]["current"]
                baseline = block["metrics"]["baseline"]
                for key in ANALYST_METRICS[block["id"]]:
                    lines.append(f"{key}: {json.dumps(current[key])} vs {json.dumps(baseline[key])}")
            lines.append("Required numerical support checks: " + json.dumps(fixed_support_constraints(blocks)))
            lines.append("Only hypotheses with prerequisite_met may be marked supported. Passing a check is necessary, "
                         "but you must still assess all measurements and conflicts. If a check fails, use possible or "
                         "contradicted as justified; never label it supported. Call submit_finding now.")
            return "\n".join(lines)

        @tool
        def submit_finding(confidence: float, severity: Literal["low", "medium", "high"], summary: str,
                           evidence_refs: list[EvidenceRef], hypotheses: list[HypothesisInput]) -> str:
            """Submit the structured evidence assessment. This only records a finding."""
            nonlocal submissions, finding
            submissions += 1
            if tool_reads == 1 and budget.calls == 2 and submissions == 1:
                finding = dict(confidence=confidence, severity=severity, summary=summary,
                               evidence_refs=evidence_refs, hypotheses=hypotheses)
                return "Submission received."
            return "Additional submission ignored. Put all hypotheses in the first submission."

        try:
            if self.model is None:
                self.model = BedrockModel(
                    boto_session=self.session, model_id=self.model_id, streaming=False, max_tokens=1100, temperature=0,
                    boto_client_config=Config(connect_timeout=2 if self.deadline is not None else 5,
                                              read_timeout=8 if self.deadline is not None else 20,
                                              retries={"total_max_attempts": 1, "mode": "standard"}),
                )
            result = _run_agent(self.model, budget, [read_evidence, submit_finding], SYSTEM_PROMPT,
                                "Investigate the current window.")
            tokens = result.metrics.accumulated_usage
            usage.update({key: tokens.get(key, 0) for key in ("inputTokens", "outputTokens")})
            if self.deadline is not None and monotonic() >= self.deadline:
                raise ValueError("investigation_time_budget")
            if finding is None or tool_reads != 1:
                raise ValueError(budget.blocked or "incomplete_bedrock_investigation")
            return json.dumps(finding, allow_nan=False)
        except ClientError as exc:
            code = exc.response["Error"]["Code"]
            if code in {"AccessDeniedException", "UnrecognizedClientException", "ExpiredTokenException"}:
                self.blocker = "bedrock_" + code
            raise ValueError("bedrock_" + code) from exc
        except BotoCoreError as exc:
            code = type(exc).__name__
            if code in {"MissingDependencyException", "NoCredentialsError", "LoginRefreshRequired"}:
                self.blocker = "bedrock_" + code
            raise ValueError("bedrock_" + code) from exc
        except ValueError:
            raise
        except Exception as exc:
            raise ValueError("bedrock_" + type(exc).__name__) from exc
        finally:
            usage.update(model_calls=budget.calls, evidence_reads=tool_reads, finding_submissions=submissions,
                         transport_calls=budget.transport_calls, tool_calls=tool_reads + submissions,
                         elapsed_ms=round((monotonic() - started) * 1000))



ADAPTIVE_PROMPT = """Investigate this workload using only the supplied observations and read-only tools.
Use at most four model turns. Submit immediately for a clear case. For competing explanations,
request only needed views together, never repeat a query, then reassess. Call submit_finding alone once.
Include each relevant hypothesis once. Independent mechanisms can coexist. Use the comparison IDs
shown in evidence, never block names, numbers or timestamps as citations:
- bot_flood: L1, increased login failures.
- scraping: C1, increased catalog requests AND increased concentration or rapid repeats.
- slow_database: D1, catalog dependency p95 up by more than 100 ms with at least five samples each.
- genuine_surge: T1, demand up with at least doubled client breadth and broadly spread activity.
Clients are pseudonyms. Volume alone does not establish genuine demand.
For supported put the matching ID in support. For contradicted put the opposing comparison in conflict
only. Omit empty lists. Use possible for ambiguous evidence. Omit irrelevant hypotheses.
Give a brief qualitative reason per hypothesis and overall uncertainty. Python resolves measurements
and limitations. Set confidence from 0 to 1. Use abstain=true and an empty hypotheses list when
no diagnosis can be established. Never propose actions, commands or limits."""


class AdaptiveHypothesisInput(TypedDict):
    type: IncidentType
    assessment: Literal["supported", "possible", "contradicted"]
    reason: str
    support: NotRequired[list[str]]
    conflict: NotRequired[list[str]]


class AdaptiveBudget(InferenceBudget):
    def __init__(self, deadline, reserve, context):
        super().__init__(MAX_ADAPTIVE_CALLS, deadline, reserve)
        self.context = context
        self.tool_calls = 0
        self.tool_attempts = 0
        self.finding_submissions = 0
        self.pending_submission = None
        self.finding = None
        self.authorized_queries = set()

    def register_hooks(self, registry: HookRegistry, **kwargs):
        super().register_hooks(registry, **kwargs)
        registry.add_callback(BeforeToolsEvent, self.before_tools)
        registry.add_callback(AfterToolsEvent, self.after_tools)

    def _query_key(self, name, arguments):
        if name == "route_behavior" and set(arguments) == {"route"} and arguments["route"] in ("login", "catalog"):
            return "route_" + arguments["route"]
        if name in {"traffic_history", "dependency_health", "waf_observations"} and not arguments:
            return name
        raise ValueError("invalid_tool_arguments")

    def before_tools(self, event: BeforeToolsEvent):
        uses = [block["toolUse"] for block in event.message["content"] if "toolUse" in block]
        self.tool_attempts += len(uses)
        self.authorized_queries.clear()
        self.pending_submission = None
        try:
            if self.tool_calls + len(uses) > MAX_ADAPTIVE_TOOL_CALLS:
                raise ValueError("tool_call_budget")
            if monotonic() >= self.deadline:
                raise ValueError("investigation_time_budget")
            if self.finding is not None:
                raise ValueError("finding_already_submitted")
            for use in uses:
                name, arguments = use["name"], use["input"]
                if not isinstance(arguments, dict):
                    raise ValueError("invalid_tool_arguments")
                if name == "submit_finding":
                    if len(uses) != 1 or set(arguments) != {
                        "confidence", "uncertainty", "hypotheses", "abstain",
                    }:
                        raise ValueError("invalid_submission_batch")
                    raw = json.dumps(arguments, allow_nan=False, separators=(",", ":"))
                    if len(raw) > 12_000:
                        raise ValueError("finding_too_large")
                    self.pending_submission = raw
                else:
                    key = self._query_key(name, arguments)
                    if key in self.context.queries or key in self.authorized_queries:
                        raise ValueError("repeated_evidence_query")
                    self.authorized_queries.add(key)
            self.tool_calls += len(uses)
        except (ValueError, TypeError, KeyError) as exc:
            self.blocked = str(exc) if type(exc) is ValueError else "invalid_tool_arguments"
            event.cancel = self.blocked
            self.authorized_queries.clear()
            self.pending_submission = None

    def read(self, key):
        if self.blocked or key not in self.authorized_queries or monotonic() >= self.deadline:
            self.blocked = self.blocked or "unauthorized_or_expired_tool_call"
            return self.blocked
        self.authorized_queries.remove(key)
        try:
            return self.context.retrieve(key)
        except ValueError as exc:
            self.blocked = str(exc)
            return self.blocked

    def submit(self):
        if self.blocked or self.pending_submission is None or self.finding is not None or monotonic() >= self.deadline:
            self.blocked = self.blocked or "unauthorized_or_expired_submission"
            return self.blocked
        self.finding_submissions += 1
        # Validate the original JSON from the permitted batch, before any tool-schema coercion.
        self.finding = self.pending_submission
        return "Finding recorded."

    def after_tools(self, event: AfterToolsEvent):
        if self.pending_submission is not None and self.finding is None:
            self.blocked = self.blocked or "invalid_finding_submission"
        if self.authorized_queries:
            self.blocked = self.blocked or "incomplete_evidence_retrieval"
        if self.finding is None and self.calls >= self.max_calls:
            self.blocked = self.blocked or "model_call_budget"
        if self.finding is not None or self.blocked:
            event.end_turn = self.blocked or "Investigation finding recorded."


class AdaptiveBedrockAnalyst:
    def __init__(self, session, model: str = DEFAULT_MODEL, *,
                 reserve: Callable[[], bool] | None = None, deadline: float | None = None):
        self.session = session
        self.model_id = MODELS[model]
        self.reserve = reserve
        self.deadline = deadline
        self.model = None

    def investigate(self, context: InvestigationEvidence, usage: dict) -> str:
        started = monotonic()
        deadline = min(started + MAX_ADAPTIVE_SECONDS,
                       self.deadline if self.deadline is not None else float("inf"))
        budget = AdaptiveBudget(deadline, self.reserve, context)
        usage.update(model_id=self.model_id, strategy="adaptive")

        @tool
        def traffic_history() -> str:
            """Read recent minute traffic trends and the healthy baseline minutes, with aggregate behavior."""
            return budget.read("traffic_history")

        @tool
        def route_behavior(route: Literal["login", "catalog"]) -> str:
            """Read the specified registered route's failures, repetition, client breadth and successful activity."""
            return budget.read("route_" + route)

        @tool
        def dependency_health() -> str:
            """Read overall and catalog dependency latency, errors, and latency sample coverage."""
            return budget.read("dependency_health")

        @tool
        def waf_observations() -> str:
            """Read edge counts, correlation completeness and capture-level evidence quality."""
            return budget.read("waf_observations")

        @tool
        def submit_finding(hypotheses: list[AdaptiveHypothesisInput], confidence: float,
                           uncertainty: str, abstain: bool) -> str:
            """Finish the investigation with one structured assessment; no action is executed."""
            return budget.submit()

        try:
            prompt = context.initial()
            if deadline - monotonic() < CALL_TIME_MARGIN + (RESERVATION_TIME_MARGIN if self.reserve else 0):
                raise ValueError("investigation_time_budget")
            if self.model is None:
                self.model = BedrockModel(
                    boto_session=self.session, model_id=self.model_id, streaming=False,
                    max_tokens=MAX_ADAPTIVE_OUTPUT_TOKENS, temperature=0,
                    boto_client_config=Config(connect_timeout=2, read_timeout=8,
                                              retries={"total_max_attempts": 1, "mode": "standard"}),
                )
            result = _run_agent(self.model, budget,
                                [traffic_history, route_behavior, dependency_health, waf_observations, submit_finding],
                                ADAPTIVE_PROMPT, prompt)
            tokens = result.metrics.accumulated_usage
            usage.update({key: tokens.get(key, 0) for key in ("inputTokens", "outputTokens")})
            if monotonic() >= deadline:
                raise ValueError("investigation_time_budget")
            if budget.blocked or budget.finding is None:
                raise ValueError(budget.blocked or "incomplete_bedrock_investigation")
            return budget.finding
        except ClientError as exc:
            raise ValueError("bedrock_" + exc.response["Error"]["Code"]) from exc
        except (BotoCoreError, TimeoutError) as exc:
            raise ValueError(budget.blocked or "bedrock_" + type(exc).__name__) from exc
        except ValueError:
            raise
        except Exception as exc:
            raise ValueError(budget.blocked or "bedrock_" + type(exc).__name__) from exc
        finally:
            usage.update(model_calls=budget.calls, transport_calls=budget.transport_calls,
                         tool_calls=budget.tool_calls, tool_attempts=budget.tool_attempts,
                         evidence_reads=len(context.queries), finding_submissions=budget.finding_submissions,
                         evidence_chars=context.chars, elapsed_ms=round((monotonic() - started) * 1000))
