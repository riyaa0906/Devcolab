import asyncio
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from uuid import uuid4

import pytest

from app.config import Settings
from app.review.agents import TASKS
from app.review.contracts import Agent, Progress, ProviderName, ReviewRequest, Snapshot
from app.review.providers import Generation, ProviderError
from app.review.workflow import Workflow

EMPTY = Generation('{"findings":[]}', 10, 4)


def make_request(*agents: Agent) -> ReviewRequest:
    return ReviewRequest(
        reviewId=uuid4(),
        executionId=uuid4(),
        files=(
            Snapshot(
                fileId=uuid4(),
                version=3,
                path="sample.py",
                language="python",
                source="return 1\n",
            ),
        ),
        **({"agents": agents} if agents else {}),
    )


@dataclass
class Fake:
    handler: Callable[[str, str], Awaitable[Generation]]
    name: ProviderName = "gemini"
    model: str = "synthetic"

    async def generate(self, system: str, source: str, tokens: int) -> Generation:
        return await self.handler(system, source)


@pytest.mark.asyncio
async def test_all_four_overlap_and_emit_progress() -> None:
    entered: set[Agent] = set()
    ready = asyncio.Event()
    events: list[Progress] = []

    async def generate(system: str, source: str) -> Generation:
        entered.add(next(agent for agent in Agent if system.startswith(TASKS[agent])))
        if len(entered) == 4:
            ready.set()
        await asyncio.wait_for(ready.wait(), 1)
        return EMPTY

    request = make_request()
    result = await Workflow(
        Settings(_env_file=None, primary_provider="gemini"), {"gemini": Fake(generate)}
    ).execute(request, events.append)
    assert result.status == "COMPLETED", result
    assert result.findings == ()
    assert entered == set(Agent)
    assert [event.event for event in events].count("finding_validation_completed") == 4
    assert (
        events[0].event == "review_started" and events[-1].event == "review_completed"
    )
    assert all(event.executionId == request.executionId for event in events)


@pytest.mark.parametrize("failed_count", [1, 2, 4])
@pytest.mark.asyncio
async def test_failures_are_isolated(failed_count: int) -> None:
    async def generate(system: str, source: str) -> Generation:
        if any(system.startswith(TASKS[agent]) for agent in list(Agent)[:failed_count]):
            raise ProviderError("REFUSAL")
        return EMPTY

    result = await Workflow(
        Settings(_env_file=None, primary_provider="gemini"), {"gemini": Fake(generate)}
    ).execute(make_request())
    assert result.status == ("FAILED" if failed_count == 4 else "PARTIAL")
    assert (
        sum(outcome.failure == "REFUSAL" for outcome in result.agents) == failed_count
    )
    assert all(len(outcome.attempts) == 1 for outcome in result.agents)


@pytest.mark.parametrize("deadline,overall", [(0.1, False), (0.1, True)])
@pytest.mark.asyncio
async def test_timeouts_preserve_completed_branches(
    deadline: float, overall: bool
) -> None:
    async def generate(system: str, source: str) -> Generation:
        if system.startswith(TASKS[Agent.BUG_DETECTION]):
            await asyncio.Event().wait()
        return EMPTY

    settings = (
        Settings(_env_file=None, primary_provider="gemini", review_timeout=deadline)
        if overall
        else Settings(_env_file=None, primary_provider="gemini", agent_timeout=deadline)
    )
    result = await Workflow(settings, {"gemini": Fake(generate)}).execute(
        make_request()
    )
    assert result.status == ("TIMED_OUT" if overall else "PARTIAL")
    assert result.agents[0].status == "TIMED_OUT"
    assert all(agent.status == "COMPLETED" for agent in result.agents[1:])


@pytest.mark.parametrize("fallback", [False, True])
@pytest.mark.asyncio
async def test_retry_and_fallback(fallback: bool) -> None:
    async def fail(system: str, source: str) -> Generation:
        raise ProviderError("RATE_LIMIT", 0.01)

    async def recover(system: str, source: str) -> Generation:
        return EMPTY

    settings = Settings(
        _env_file=None,
        primary_provider="gemini",
        fallback_provider="groq" if fallback else None,
    )
    runner = Workflow(settings, {"gemini": Fake(fail), "groq": Fake(recover, "groq")})
    result = await runner.execute(make_request(Agent.TEST_GENERATION))
    assert result.status == ("COMPLETED" if fallback else "FAILED")
    assert [item.provider for item in result.agents[0].attempts] == [
        "gemini",
        "groq" if fallback else "gemini",
    ]


@pytest.mark.asyncio
async def test_cancellation_reaches_provider() -> None:
    entered = asyncio.Event()
    stopped = asyncio.Event()

    async def generate(system: str, source: str) -> Generation:
        entered.set()
        try:
            await asyncio.Event().wait()
        finally:
            stopped.set()
        return EMPTY

    runner = Workflow(
        Settings(_env_file=None, primary_provider="gemini"), {"gemini": Fake(generate)}
    )
    task = asyncio.create_task(runner.execute(make_request(Agent.CODE_QUALITY)))
    await asyncio.wait_for(entered.wait(), 1)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    await asyncio.wait_for(stopped.wait(), 1)


@pytest.mark.asyncio
async def test_simultaneous_reviews_keep_findings_separate() -> None:
    async def generate(system: str, source: str) -> Generation:
        file = json.loads(source)["files"][0]
        await asyncio.sleep(0)
        return Generation(
            json.dumps(
                {
                    "findings": [
                        {
                            "fileId": file["fileId"],
                            "version": file["version"],
                            "category": "logic",
                            "severity": "HIGH",
                            "startLine": 1,
                            "endLine": 1,
                            "title": "Sample",
                            "explanation": "Illustration",
                            "remediation": "Review the return value",
                        }
                    ]
                }
            ),
            None,
            None,
        )

    runner = Workflow(
        Settings(_env_file=None, primary_provider="gemini"), {"gemini": Fake(generate)}
    )
    requests = [make_request(Agent.BUG_DETECTION), make_request(Agent.CODE_QUALITY)]
    results = await asyncio.gather(*(runner.execute(request) for request in requests))
    assert [result.findings[0].fileId for result in results] == [
        request.files[0].fileId for request in requests
    ]


@pytest.mark.asyncio
async def test_provider_concurrency_is_shared_across_reviews() -> None:
    active = 0
    peak = 0
    calls = 0

    async def generate(system: str, source: str) -> Generation:
        nonlocal active, peak, calls
        active += 1
        calls += 1
        peak = max(peak, active)
        try:
            await asyncio.sleep(0.01)
            return EMPTY
        finally:
            active -= 1

    settings = Settings(
        _env_file=None, primary_provider="gemini", max_provider_requests=2
    )
    runner = Workflow(settings, {"gemini": Fake(generate)})
    results = await asyncio.gather(
        runner.execute(make_request()), runner.execute(make_request())
    )
    assert all(item.status == "COMPLETED" for item in results)
    assert peak == 2 and calls == 8


@pytest.mark.asyncio
async def test_permanent_errors_never_use_fallback_and_emit_failure() -> None:
    async def reject(system: str, source: str) -> Generation:
        raise ProviderError("AUTHENTICATION")

    async def unexpected(system: str, source: str) -> Generation:
        pytest.fail("fallback must not run")

    settings = Settings(
        _env_file=None, primary_provider="gemini", fallback_provider="groq"
    )
    runner = Workflow(
        settings, {"gemini": Fake(reject), "groq": Fake(unexpected, "groq")}
    )
    events: list[Progress] = []
    result = await runner.execute(make_request(Agent.SECURITY_ANALYSIS), events.append)
    assert result.status == "FAILED"
    assert len(result.agents[0].attempts) == 1
    assert [event.event for event in events] == [
        "review_started",
        "agent_started",
        "agent_failed",
        "consolidation_completed",
        "review_failed",
    ]


@pytest.mark.asyncio
async def test_prompt_budget_prevents_provider_call() -> None:
    async def unexpected(system: str, source: str) -> Generation:
        pytest.fail("budget must prevent sending")

    settings = Settings(
        _env_file=None, primary_provider="gemini", max_prompt_bytes=1024
    )
    request = make_request(Agent.CODE_QUALITY)
    file = request.files[0].model_copy(update={"source": "x" * 1500})
    request = request.model_copy(update={"files": (file,)})
    result = await Workflow(settings, {"gemini": Fake(unexpected)}).execute(request)
    assert result.agents[0].failure == "INPUT_LIMIT"
    assert not result.agents[0].attempts


@pytest.mark.asyncio
async def test_diagnostic_redacts_unknown_validation_keys() -> None:
    async def generate(system: str, source: str) -> Generation:
        return Generation(
            '{"findings":[],"never-emit-this-key":"never-emit-this-value"}', 12, 10
        )

    diagnostics: list[dict[str, object]] = []
    result = await Workflow(
        Settings(_env_file=None, primary_provider="gemini"),
        {"gemini": Fake(generate)},
        diagnostics.append,
    ).execute(make_request(Agent.BUG_DETECTION))
    assert result.status == "FAILED"
    assert diagnostics[0]["stage"] == "schema_validation"
    assert diagnostics[0]["validationErrors"] == [
        {"type": "extra_forbidden", "location": ["<unknown field>"]},
    ]
    assert "never-emit" not in result.model_dump_json() + json.dumps(diagnostics)
