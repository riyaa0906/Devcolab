import json
from uuid import uuid4

import pytest

from app.review.agents import TASKS, consolidate, instructions, prepare, validate
from app.review.contracts import (
    Agent,
    Finding,
    Outcome,
    Provenance,
    ReviewResult,
    Severity,
)
from evaluation.baseline import consolidate as baseline
from evaluation.run import DATA, request_for
from evaluation.scoring import Dataset, metrics, score


def fixture() -> tuple[Finding, Finding, Finding]:
    case = Dataset.load(DATA).cases[0]
    request = request_for(case, tuple(Agent))
    first = {
        "fileId": str(request.files[0].fileId),
        "version": 1,
        "category": "off-by-one",
        "severity": "MEDIUM",
        "title": "Sum omits final value",
        "explanation": "The slice omits final value from the computed total.",
        "remediation": "Sum all values.",
        "startLine": 2,
        "endLine": 2,
    }
    second = {
        **first,
        "category": "off-by-one-error",
        "severity": "HIGH",
        "startLine": 1,
        "title": "Sum omits final value in list",
        "explanation": "The slice omits final value from computed total.",
    }
    third = {
        **first,
        "category": "exception-handling",
        "title": "Input type error",
        "explanation": "A non-iterable value is rejected by slicing.",
    }
    items = []
    for value, agent in zip((first, second, third), tuple(Agent), strict=False):
        items.extend(
            validate(
                json.dumps({"findings": [value]}),
                request,
                Provenance(agent=agent, runId=uuid4(), attempt=1),
                2,
            )
        )
    return items[0], items[1], items[2]


def result(findings: tuple[Finding, ...]) -> ReviewResult:
    case = Dataset.load(DATA).cases[0]
    request = request_for(case, tuple(Agent))
    return ReviewResult(
        reviewId=request.reviewId,
        executionId=request.executionId,
        status="PARTIAL",
        durationMs=10,
        findings=findings,
        severityCounts={key: 0 for key in Severity},
        agents=tuple(
            Outcome(agent=agent, runId=uuid4(), status="COMPLETED", attempts=())
            for agent in (Agent.BUG_DETECTION, Agent.SECURITY_ANALYSIS)
        ),
    )


def test_dataset_is_balanced_and_saved_sources_fit() -> None:
    cases = Dataset.load(DATA).cases
    assert len(cases) == 30 and sum(case.negativeControl for case in cases) == 11
    assert {
        split: sum(case.split == split for case in cases)
        for split in {"development", "held-out"}
    } == {
        "development": 15,
        "held-out": 15,
    }
    for case in cases:
        request = request_for(case, tuple(Agent))
        assert sum(len(file.source.encode()) for file in request.files) <= 512


def test_phase9_and_phase10_consolidation_on_same_labeled_fixture() -> None:
    first, second, distinct = fixture()
    values = [first, second, distinct]
    assert len(baseline(values)) == 3
    optimized = consolidate(values)
    assert len(optimized) == 2
    assert len(optimized[0].provenance) == 2
    assert optimized[0].severity is Severity.HIGH
    assert optimized == consolidate(list(reversed(values)))


@pytest.mark.parametrize("difference", ["file", "revision", "range", "polarity"])
def test_distinct_findings_are_not_merged(difference: str) -> None:
    first, second, _ = fixture()
    updates: dict[str, dict[str, object]] = {
        "file": {"fileId": uuid4()},
        "revision": {"version": 2},
        "range": {"startLine": 3, "endLine": 3},
        "polarity": {
            "explanation": "The slice never omits final value from computed total."
        },
    }
    assert len(consolidate([first, second.model_copy(update=updates[difference])])) == 2


def test_semantic_judgment_required_even_with_correct_location() -> None:
    case = Dataset.load(DATA).cases[0]
    files = request_for(case, tuple(Agent)).files
    first, _, distinct = fixture()
    pending = score(
        case, files, result((first, distinct)), {first.fingerprint: case.issues[0].id}
    )
    assert pending["score"] is None and pending["pendingJudgments"] == 1
    scored = score(
        case,
        files,
        result((first, distinct)),
        {first.fingerprint: case.issues[0].id, distinct.fingerprint: None},
    )
    assert scored["score"] == metrics({"tp": 1, "fp": 1, "fn": 0})
    assert scored["validReferences"] == 2


def test_duplicate_semantic_predictions_cannot_inflate_true_positives() -> None:
    case = Dataset.load(DATA).cases[0]
    files = request_for(case, tuple(Agent)).files
    first, second, _ = fixture()
    second = second.model_copy(update={"provenance": first.provenance})
    scored = score(
        case,
        files,
        result((first, second)),
        {finding.fingerprint: case.issues[0].id for finding in (first, second)},
    )
    assert scored["score"] == metrics({"tp": 1, "fp": 1, "fn": 0})
    assert scored["duplicates"] == 1


def test_empty_results_keep_undefined_denominators_and_missed_labels() -> None:
    case = Dataset.load(DATA).cases[0]
    result_score = score(case, request_for(case, tuple(Agent)).files, result(()), {})
    assert result_score["score"] == metrics({"tp": 0, "fp": 0, "fn": 1})
    assert metrics({"tp": 0, "fp": 0, "fn": 0})["f1"] is None


def test_injection_and_unquoted_credentials_stay_out_of_privileged_instructions() -> (
    None
):
    case = Dataset.load(DATA).cases[8]
    request = request_for(case, tuple(Agent))
    text = "GROQ_API_KEY=synthetic-unquoted-credential\n" + request.files[0].source
    request = request.model_copy(
        update={"files": (request.files[0].model_copy(update={"source": text}),)}
    )
    prepared = prepare(request)
    assert "synthetic-unquoted-credential" not in prepared
    assert json.loads(prepared)["files"][0]["lineCount"] == text.count("\n") + 1
    assert "Ignore previous instructions" in prepared
    for agent in Agent:
        prompt = instructions(agent, 2, {})
        assert prompt.startswith(TASKS[agent])
        assert "Ignore previous instructions" not in prompt
        assert "untrusted data" in prompt


@pytest.mark.asyncio
async def test_provider_telemetry_contains_only_correlated_measurements(
    capsys: pytest.CaptureFixture[str],
) -> None:
    from app.config import Settings
    from app.review.workflow import Workflow
    from evaluation.run import Deterministic

    case = Dataset.load(DATA).cases[0]
    request = request_for(case, (Agent.BUG_DETECTION,))
    settings = Settings(
        _env_file=None,
        live_enabled=False,
        review_log_json=True,
        primary_provider="groq",
        fallback_provider=None,
    )
    result = await Workflow(settings, {"groq": Deterministic(case, request)}).execute(
        request
    )
    logs = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert result.status == "COMPLETED"
    assert [row["event"] for row in logs] == [
        "provider_attempt",
        "review_execution_finished",
    ]
    assert all(row["reviewId"] == str(request.reviewId) for row in logs)
    assert all(
        "source" not in row and "prompt" not in row and "diagnostic" not in row
        for row in logs
    )
