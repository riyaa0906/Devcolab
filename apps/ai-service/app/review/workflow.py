import asyncio
import operator
import random
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import partial
from typing import Annotated, Literal, TypedDict
from uuid import UUID, uuid4

from langgraph.graph import END, START, StateGraph
from langgraph.runtime import Runtime
from langsmith import tracing_context
from pydantic import ValidationError

from ..config import Settings
from .agents import consolidate, instructions, prepare, validate
from .contracts import (
    Agent,
    Attempt,
    DraftFinding,
    Failure,
    Finding,
    Outcome,
    Progress,
    Provenance,
    ProviderName,
    ReviewRequest,
    ReviewResult,
    Severity,
)
from .providers import Provider, ProviderError, native_schema
from .telemetry import write_event

TRANSIENT = {"TIMEOUT", "UNAVAILABLE", "RATE_LIMIT"}
OUTPUT_SCHEMA = native_schema(strict=False)


@dataclass
class Branch:
    agent: Agent
    run_id: UUID = field(default_factory=uuid4)
    attempts: list[Attempt] = field(default_factory=list)
    outcome: Outcome | None = None
    findings: list[Finding] = field(default_factory=list)


class State(TypedDict, total=False):
    request: ReviewRequest
    source: str
    findings: Annotated[list[Finding], operator.add]
    outcomes: Annotated[list[Outcome], operator.add]
    consolidated: tuple[Finding, ...]


@dataclass
class Execution:
    request: ReviewRequest
    branches: dict[Agent, Branch]
    deadline: float
    callback: Callable[[Progress], None] | None
    merge: Callable[[list[Finding]], tuple[Finding, ...]]

    def emit(
        self,
        event: Progress,
        /,
    ) -> None:
        if self.callback:
            self.callback(event)

    def progress(
        self, name: str, branch: Branch | None = None, **details: object
    ) -> None:
        self.emit(
            Progress.model_validate(
                {
                    "event": name,
                    "reviewId": self.request.reviewId,
                    "executionId": self.request.executionId,
                    "agent": branch.agent if branch else None,
                    "runId": branch.run_id if branch else None,
                    **details,
                }
            )
        )


def prepare_node(state: State) -> State:
    return {"source": prepare(state["request"])}


def consolidate_node(state: State, runtime: Runtime[Execution]) -> State:
    findings = runtime.context.merge(state["findings"])
    runtime.context.progress("consolidation_completed", count=len(findings))
    return {"consolidated": findings}


class Workflow:
    def __init__(
        self,
        settings: Settings,
        providers: dict[ProviderName, Provider],
        diagnostics: Callable[[dict[str, object]], None] | None = None,
        *,
        prompt: Callable[[Agent, int, object], str] = instructions,
        merge: Callable[[list[Finding]], tuple[Finding, ...]] = consolidate,
    ) -> None:
        self.settings = settings
        self.prompt = prompt
        self.merge = merge
        self.diagnostics = diagnostics
        self.providers = providers
        self.provider_slots = asyncio.Semaphore(settings.max_provider_requests)
        self.review_slots = asyncio.Semaphore(settings.max_reviews)
        graph = StateGraph(State, context_schema=Execution)
        graph.add_node("prepare", prepare_node)
        graph.add_edge(START, "prepare")
        for agent in Agent:
            graph.add_node(agent.value, partial(self.run_branch, agent))
            graph.add_edge("prepare", agent.value)
        graph.add_node("consolidate", consolidate_node)
        graph.add_edge([agent.value for agent in Agent], "consolidate")
        graph.add_edge("consolidate", END)
        self.graph = graph.compile()

    async def run_branch(
        self, agent: Agent, state: State, runtime: Runtime[Execution]
    ) -> State:
        execution = runtime.context
        if agent not in execution.branches:
            return {"findings": []}
        branch = execution.branches[agent]
        execution.progress("agent_started", branch)
        deadline = min(
            execution.deadline, time.monotonic() + self.settings.agent_timeout
        )
        failure: Failure | None = "INTERNAL"
        try:
            async with asyncio.timeout(self.settings.agent_timeout):
                failure = await self.attempts(branch, state, execution, deadline)
        except TimeoutError:
            failure = "TIMEOUT"
        except Exception:
            failure = "INTERNAL"
        if branch.outcome is None:
            self.fail(branch, execution, failure or "INTERNAL")
        assert branch.outcome is not None
        return {"findings": branch.findings, "outcomes": [branch.outcome]}

    @staticmethod
    def fail(branch: Branch, execution: Execution, failure: Failure) -> None:
        branch.outcome = Outcome(
            agent=branch.agent,
            runId=branch.run_id,
            status="TIMED_OUT"
            if failure in {"TIMEOUT", "REVIEW_DEADLINE"}
            else "FAILED",
            attempts=tuple(branch.attempts),
            failure=failure,
        )
        execution.progress("agent_failed", branch, failure=failure)

    async def attempts(
        self,
        branch: Branch,
        state: State,
        execution: Execution,
        deadline: float,
    ) -> Failure | None:
        settings = self.settings
        provider = self.providers[settings.primary_provider]
        system = self.prompt(branch.agent, settings.max_findings, OUTPUT_SCHEMA)
        source = state["source"]
        if len(system.encode()) + len(source.encode()) > settings.max_prompt_bytes:
            return "INPUT_LIMIT"

        request = state["request"]
        max_attempts = min(
            settings.max_attempts, request.attemptLimit or settings.max_attempts
        )
        max_tokens = min(
            settings.max_output_tokens,
            request.outputTokenLimit or settings.max_output_tokens,
        )
        for number in range(1, max_attempts + 1):
            started_at = datetime.now(UTC)
            started = time.monotonic()
            failure: Failure | None = None
            retry_after = None
            input_tokens = output_tokens = None
            actual_model = provider.model
            diagnostic: dict[str, object] = {}
            try:
                remaining = min(deadline - started, settings.attempt_timeout)
                async with asyncio.timeout(remaining), self.provider_slots:
                    generation = await provider.generate(system, source, max_tokens)
                    diagnostic = dict(generation.diagnostic or {})
                    actual_model = generation.model or provider.model
                    input_tokens, output_tokens = (
                        generation.input_tokens,
                        generation.output_tokens,
                    )
                    branch.findings = validate(
                        generation.text,
                        state["request"],
                        Provenance(
                            agent=branch.agent, runId=branch.run_id, attempt=number
                        ),
                        settings.max_findings,
                    )
                    diagnostic.update(stage="validated")
            except TimeoutError:
                failure = "TIMEOUT"
                diagnostic.update(stage="attempt_deadline")
            except ProviderError as error:
                failure, retry_after = error.code, error.retry_after
                diagnostic.update(error.diagnostic)
                raw_input = diagnostic.get("inputTokens")
                raw_output = diagnostic.get("outputTokens")
                input_tokens = raw_input if isinstance(raw_input, int) else None
                output_tokens = raw_output if isinstance(raw_output, int) else None
            except ValidationError as error:
                failure = "MALFORMED_OUTPUT"
                errors = error.errors(
                    include_url=False, include_context=False, include_input=False
                )
                known = {"findings", *DraftFinding.model_fields}
                diagnostic.update(
                    stage="schema_validation",
                    jsonDecodeFailed=any(
                        item["type"] == "json_invalid" for item in errors
                    ),
                    validationErrors=[
                        {
                            "type": item["type"],
                            "location": [
                                key
                                if isinstance(key, int) or key in known
                                else "<unknown field>"
                                for key in item["loc"]
                            ],
                        }
                        for item in errors[:12]
                    ],
                )
            except ValueError as error:
                failure = "MALFORMED_OUTPUT"
                diagnostic.update(
                    stage="finding_validation",
                    errorCode=str(error)
                    if str(error)
                    in {
                        "too many findings",
                        "unknown file ID",
                        "revision mismatch",
                        "empty source",
                        "invalid line range",
                        "invalid finding text",
                    }
                    else None,
                )
            except asyncio.CancelledError:
                branch.attempts.append(
                    Attempt(
                        number=number,
                        provider=provider.name,
                        model=provider.model,
                        durationMs=int((time.monotonic() - started) * 1000),
                        startedAt=started_at,
                        completedAt=datetime.now(UTC),
                        failure="TIMEOUT",
                    )
                )
                raise
            except Exception:
                failure = "INTERNAL"
            branch.attempts.append(
                Attempt(
                    number=number,
                    provider=provider.name,
                    model=actual_model,
                    durationMs=int((time.monotonic() - started) * 1000),
                    startedAt=started_at,
                    completedAt=datetime.now(UTC),
                    failure=failure,
                    inputTokens=input_tokens,
                    outputTokens=output_tokens,
                )
            )
            if settings.review_log_json:
                write_event(
                    "provider_attempt",
                    {
                        "reviewId": str(request.reviewId),
                        "executionId": str(request.executionId),
                        "runId": str(branch.run_id),
                        "agent": branch.agent,
                        "attempt": number,
                        "provider": provider.name,
                        "durationMs": branch.attempts[-1].durationMs,
                        "failure": failure,
                        "inputTokens": input_tokens,
                        "outputTokens": output_tokens,
                        "reasoningTokens": diagnostic.get("reasoningTokens")
                        if type(diagnostic.get("reasoningTokens")) is int
                        else None,
                    },
                )
            if self.diagnostics:
                self.diagnostics(
                    {
                        **diagnostic,
                        "agent": branch.agent,
                        "provider": provider.name,
                        "failure": failure,
                        "retryAfterSeconds": retry_after,
                        "durationMs": branch.attempts[-1].durationMs,
                        "inputTokens": input_tokens,
                        "outputTokens": output_tokens,
                    }
                )
            if failure is None:
                branch.outcome = Outcome(
                    agent=branch.agent,
                    runId=branch.run_id,
                    status="COMPLETED",
                    attempts=tuple(branch.attempts),
                )
                execution.progress(
                    "finding_validation_completed", branch, count=len(branch.findings)
                )
                execution.progress("agent_completed", branch, attempt=number)
                return None
            if failure not in TRANSIENT or number >= max_attempts:
                return failure
            delay = max(retry_after or 0, random.uniform(0.05, 0.1) * 2 ** (number - 1))
            if time.monotonic() + delay >= deadline:
                return failure
            execution.progress(
                "agent_retrying", branch, attempt=number + 1, failure=failure
            )
            if (
                settings.fallback_provider
                and settings.fallback_provider in self.providers
            ):
                provider = self.providers[settings.fallback_provider]
            await asyncio.sleep(delay)
        return "INTERNAL"

    async def execute(
        self,
        request: ReviewRequest,
        callback: Callable[[Progress], None] | None = None,
    ) -> ReviewResult:
        if self.settings.primary_provider not in self.providers:
            raise ProviderError("UNAVAILABLE")
        if (
            sum(len(file.source.encode()) for file in request.files)
            > self.settings.max_input_bytes
        ):
            raise ProviderError("INPUT_LIMIT")
        started = time.monotonic()
        execution = Execution(
            request,
            {agent: Branch(agent) for agent in request.agents},
            started + self.settings.review_timeout,
            callback,
            self.merge,
        )
        execution.progress("review_started")
        timed_out = False
        graph_outcomes: dict[Agent, Outcome] = {}
        failure: Failure = "INTERNAL"
        findings: tuple[Finding, ...] | None = None
        try:
            async with asyncio.timeout_at(
                asyncio.get_running_loop().time() + self.settings.review_timeout
            ):
                async with self.review_slots:
                    with tracing_context(enabled=False):
                        state = await self.graph.ainvoke(
                            {"request": request, "findings": [], "outcomes": []},
                            context=execution,
                            config={"callbacks": [], "max_concurrency": 4},
                        )
                    findings = state["consolidated"]
                    graph_outcomes = {item.agent: item for item in state["outcomes"]}
        except TimeoutError:
            timed_out = True
            failure = "REVIEW_DEADLINE"
        except Exception:
            timed_out = False
        outcomes = []
        for branch in execution.branches.values():
            if branch.outcome is None:
                self.fail(branch, execution, failure)
            assert branch.outcome is not None
            outcomes.append(graph_outcomes.get(branch.agent, branch.outcome))
        successful = sum(outcome.status == "COMPLETED" for outcome in outcomes)
        status: Literal["COMPLETED", "PARTIAL", "FAILED", "TIMED_OUT"] = (
            "TIMED_OUT"
            if timed_out
            else "COMPLETED"
            if successful == len(outcomes)
            else "PARTIAL"
            if successful
            else "FAILED"
        )
        if findings is None:
            findings = self.merge(
                [
                    finding
                    for branch in execution.branches.values()
                    for finding in branch.findings
                ]
            )
            execution.progress("consolidation_completed", count=len(findings))
        if status in {"COMPLETED", "PARTIAL"}:
            execution.progress("review_completed", count=len(findings))
        else:
            codes = {item.failure for item in outcomes}
            common_failure = next(iter(codes)) if len(codes) == 1 else None
            execution.progress(
                "review_failed", failure=failure if timed_out else common_failure
            )
        duration = int((time.monotonic() - started) * 1000)
        if self.settings.review_log_json:
            write_event(
                "review_execution_finished",
                {
                    "reviewId": str(request.reviewId),
                    "executionId": str(request.executionId),
                    "durationMs": duration,
                    "status": status,
                    "findings": len(findings),
                    "attempts": sum(len(outcome.attempts) for outcome in outcomes),
                },
            )
        return ReviewResult(
            reviewId=request.reviewId,
            executionId=request.executionId,
            status=status,
            durationMs=duration,
            agents=tuple(outcomes),
            findings=findings,
            severityCounts={
                severity: sum(item.severity == severity for item in findings)
                for severity in Severity
            },
        )
