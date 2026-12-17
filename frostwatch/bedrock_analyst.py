import json
from time import monotonic
from typing import Literal

from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from strands import Agent, tool
from strands.hooks import BeforeModelCallEvent, HookProvider, HookRegistry
from strands.models import BedrockModel
from strands.tools.executors import SequentialToolExecutor
from typing_extensions import TypedDict

from frostwatch.analyst import SYSTEM_PROMPT

MODELS = {"micro": "amazon.nova-micro-v1:0", "lite": "amazon.nova-lite-v1:0"}
DEFAULT_MODEL = "micro"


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
    def __init__(self):
        self.calls = 0

    def register_hooks(self, registry: HookRegistry, **kwargs):
        registry.add_callback(BeforeModelCallEvent, self.consume)

    def consume(self, event: BeforeModelCallEvent):
        if self.calls >= 2:
            event.cancel = "model_call_budget"
            return
        self.calls += 1


class BedrockAnalyst:
    def __init__(self, session, model: str = DEFAULT_MODEL):
        self.session = session
        self.model_id = MODELS[model]
        self.model = None
        self.blocker = None

    def __call__(self, blocks, usage):
        usage["model_id"] = self.model_id
        if self.blocker:
            raise ValueError(self.blocker)
        started = monotonic()
        budget = InferenceBudget()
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
            lines.append("Assess competing hypotheses and call submit_finding now.")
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
                    boto_client_config=Config(connect_timeout=5, read_timeout=20,
                                              retries={"total_max_attempts": 1, "mode": "standard"}),
                )
            result = Agent(
                model=self.model, tools=[read_evidence, submit_finding], system_prompt=SYSTEM_PROMPT,
                hooks=[budget], callback_handler=None, retry_strategy=None,
                tool_executor=SequentialToolExecutor(),
            )("Investigate the current window.")
            tokens = result.metrics.accumulated_usage
            usage.update({key: tokens.get(key, 0) for key in ("inputTokens", "outputTokens")})
            if finding is None or tool_reads != 1:
                raise ValueError("incomplete_bedrock_investigation")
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
        finally:
            usage.update(model_calls=budget.calls, evidence_reads=tool_reads, finding_submissions=submissions,
                         elapsed_ms=round((monotonic() - started) * 1000))

