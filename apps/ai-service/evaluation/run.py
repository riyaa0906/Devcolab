"""Run the synthetic benchmark with explicit approval gates for live providers."""

import argparse
import asyncio
import csv
import hashlib
import json
import os
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import NAMESPACE_URL, uuid5

import httpx

from app.config import Settings
from app.review.agents import TASKS, consolidate, instructions, prepare
from app.review.contracts import (
    Agent,
    ProviderName,
    ReviewRequest,
    ReviewResult,
    Snapshot,
)
from app.review.providers import Generation, configured_providers
from app.review.workflow import OUTPUT_SCHEMA, Workflow

from . import baseline
from .scoring import Case, Dataset, metrics, ratio, score

DATA = Path(__file__).with_name("cases.json")
BASELINE = "99235fc172e547ac879a12e2ca032d32d3226e9a"


def request_for(case: Case, agents: tuple[Agent, ...]) -> ReviewRequest:
    identity = uuid5(NAMESPACE_URL, "devcolab-evaluation/" + case.id)
    return ReviewRequest(
        reviewId=identity,
        executionId=uuid5(identity, "execution"),
        files=tuple(
            Snapshot(
                fileId=uuid5(identity, file.path),
                version=1,
                source=file.source,
                path=file.path,
                language=case.language,
            )
            for file in case.files
        ),
        agents=agents,
        attemptLimit=1,
        outputTokenLimit=768,
    )


class Deterministic:
    name: ProviderName = "groq"
    model = "synthetic-contract-fixture"

    def __init__(self, case: Case, request: ReviewRequest) -> None:
        self.case = case
        self.request = request

    async def generate(self, system: str, source: str, tokens: int) -> Generation:
        agent = next(
            agent
            for agent in Agent
            if system.startswith((TASKS[agent], baseline.TASKS[agent]))
        )
        files = {file.path: file for file in self.request.files}
        predictions = [
            {
                "fileId": str(files[issue.file].fileId),
                "version": 1,
                "startLine": issue.start,
                "endLine": issue.end,
                "category": issue.category,
                "title": issue.id,
                "explanation": "Synthetic contract test record.",
                "remediation": "Synthetic contract test record.",
                "severity": issue.severities[0],
            }
            for issue in self.case.issues
            if agent in issue.agents
        ]
        return Generation(json.dumps({"findings": predictions}), None, None)


def dump(path: Path, value: object) -> None:
    # Atomic replacement so a crash leaves the last complete checkpoint intact.
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, indent=2) + "\n")
    temporary.replace(path)


def reports(
    out: Path,
    checkpoint: dict[str, Any],
    cases: dict[str, Case],
    adjudication: dict[str, Any],
) -> None:
    rows: list[dict[str, Any]] = []
    for case_id, entry in checkpoint["results"].items():
        case = cases[case_id]
        response = ReviewResult.model_validate(entry["result"])
        judgments = adjudication.get(case_id, {})
        if checkpoint["config"]["provider"] == "deterministic":
            judgments = {item.fingerprint: item.title for item in response.findings}
        request = request_for(
            case, tuple(Agent(value) for value in checkpoint["config"]["agents"])
        )
        diagnostic = entry["diagnostics"]
        stages = [item.get("stage") for item in diagnostic]
        decoded = [
            stage
            for stage in stages
            if stage
            in {
                "validated",
                "schema_validation",
                "finding_validation",
                "provider_decode",
            }
        ]
        structured = sum(
            stage in {"validated", "finding_validation"} for stage in decoded
        )
        rows.append(
            {
                "id": case_id,
                "status": response.status,
                "durationMs": response.durationMs,
                "findings": len(response.findings),
                "providerRequests": sum(len(item.attempts) for item in response.agents),
                "completedAgents": sum(
                    item.status == "COMPLETED" for item in response.agents
                ),
                "selectedAgents": len(response.agents),
                "structuredResponses": structured,
                "decodableAttempts": len(decoded),
                "schemaValidity": ratio(structured, len(decoded)),
                "sourceReferenceFailureAttempts": sum(
                    item.get("errorCode")
                    in {
                        "unknown file ID",
                        "revision mismatch",
                        "empty source",
                        "invalid line range",
                    }
                    for item in diagnostic
                    if item.get("stage") == "finding_validation"
                ),
                "inputTokens": token_total(diagnostic, "inputTokens"),
                "outputTokens": token_total(diagnostic, "outputTokens"),
                "reasoningTokens": token_total(diagnostic, "reasoningTokens"),
                **score(case, request.files, response, judgments),
            }
        )
    totals = {"tp": 0, "fp": 0, "fn": 0}
    finalized = bool(rows) and all(row["score"] is not None for row in rows)
    if finalized:
        for row in rows:
            for key in totals:
                totals[key] += row["score"][key]
    controls = [
        row["negativeFalseAlarm"] for row in rows if cases[row["id"]].negativeControl
    ]
    metadata = checkpoint["config"]

    def breakdown(field: str) -> dict[str, object] | None:
        if not finalized:
            return None
        totals_by_group: dict[str, dict[str, int]] = {}
        for row in rows:
            for group, counts in row[field].items():
                total = totals_by_group.setdefault(group, {"tp": 0, "fp": 0, "fn": 0})
                for key in total:
                    total[key] += counts[key]
        return {
            group: metrics({"tp": values["tp"], "fp": values["fp"], "fn": values["fn"]})
            for group, values in sorted(totals_by_group.items())
        }

    summary = {
        "cases": len(rows),
        "plannedCases": len(metadata["cases"]),
        "categories": breakdown("categories"),
        "agents": breakdown("agents"),
        "semanticMetrics": metrics(
            {"tp": totals["tp"], "fp": totals["fp"], "fn": totals["fn"]}
        )
        if finalized
        else None,
        "cleanCaseFalsePositiveRate": ratio(
            sum(value is True for value in controls), len(controls)
        )
        if finalized
        else None,
        "duplicateRate": ratio(
            sum(row["duplicates"] for row in rows), sum(row["findings"] for row in rows)
        )
        if finalized
        else None,
        "conditionalRecall": ratio(
            totals["tp"], sum(row["successfulAgentIssueCount"] for row in rows)
        )
        if finalized
        else None,
        "agentCompletionRate": ratio(
            sum(row["completedAgents"] for row in rows),
            sum(row["selectedAgents"] for row in rows),
        ),
        "reviewCompletionRate": ratio(
            sum(row["status"] == "COMPLETED" for row in rows), len(rows)
        ),
        "partialRate": ratio(
            sum(row["status"] == "PARTIAL" for row in rows), len(rows)
        ),
        "sourceReferenceValidity": ratio(
            sum(row["validReferences"] for row in rows),
            sum(row["findings"] for row in rows),
        ),
        "structuredOutputValidity": ratio(
            sum(row["structuredResponses"] for row in rows),
            sum(row["decodableAttempts"] for row in rows),
        ),
        "sourceReferenceFailureAttempts": sum(
            row["sourceReferenceFailureAttempts"] for row in rows
        ),
        "reservedRequests": checkpoint["reservedRequests"],
        "reservedTokens": checkpoint["reservedTokens"],
    }
    dump(
        out / "report.json",
        {
            "startedAt": checkpoint["startedAt"],
            "configuration": metadata,
            "summary": summary,
            "cases": rows,
        },
    )
    fields = [
        "id",
        "status",
        "durationMs",
        "findings",
        "validReferences",
        "pendingJudgments",
        "providerRequests",
        "completedAgents",
        "selectedAgents",
        "schemaValidity",
        "inputTokens",
        "outputTokens",
        "reasoningTokens",
        "tp",
        "fp",
        "fn",
    ]
    with (out / "report.csv").open("w", newline="") as handle:
        writer = csv.DictWriter(
            handle, fieldnames=fields, extrasaction="ignore", lineterminator="\n"
        )
        writer.writeheader()
        writer.writerows({**row, **(row["score"] or {})} for row in rows)
    (out / "report.md").write_text(
        "# DevColab synthetic benchmark\n\n"
        f"Run started {checkpoint['startedAt']}. Dataset {metadata['datasetVersion']}. "
        f"Provider {metadata['provider']}. Model {metadata['model']}. "
        f"Cases completed {len(rows)}.\n\n"
        + (
            "Synthetic fixture scores verify the harness only.\n\n"
            if metadata["provider"] == "deterministic"
            else ""
        )
        + "\n".join(f"- {key} `{json.dumps(value)}`" for key, value in summary.items())
        + "\n"
    )


def token_total(rows: list[dict[str, Any]], key: str) -> int | None:
    values = [row[key] for row in rows if type(row.get(key)) is int]
    return sum(values) if values else None


async def run(options: argparse.Namespace) -> None:
    dataset = Dataset.load(DATA)
    cases = {case.id: case for case in dataset.cases}
    chosen = (
        [cases[key] for key in options.case]
        if options.case
        else [
            case
            for case in dataset.cases
            if options.split == "all" or case.split == options.split
        ]
    )
    agents = (
        tuple(dict.fromkeys(Agent(item) for item in options.agent))
        if options.agent
        else tuple(Agent)
    )
    if len({case.id for case in chosen}) != len(chosen):
        raise SystemExit("Duplicate case selection")
    if not chosen:
        raise SystemExit("No selected cases")
    live = options.provider != "deterministic"
    if live and (
        not options.case
        or (not options.approve_live and not options.plan and not options.score_only)
    ):
        raise SystemExit("Live runs require explicit case IDs and --approve-live")
    if live and not (
        1 <= options.max_requests <= 30
        and 1 <= options.max_tokens <= 50000
        and options.pace >= 60
    ):
        raise SystemExit(
            "Live run requires at most 30 requests, 50,000 estimated tokens and 60-second pacing"
        )
    settings = (
        Settings()
        if live
        else Settings(
            _env_file=None,
            live_enabled=False,
            primary_provider="groq",
            fallback_provider=None,
        )
    )
    if (
        live
        and not options.plan
        and not options.score_only
        and (not settings.live_enabled or not settings.live_test_enabled)
    ):
        raise SystemExit("Both live flags are required")
    provider = options.provider if live else "groq"
    settings = settings.model_copy(
        update={
            "primary_provider": provider,
            "fallback_provider": None,
            "max_attempts": 1,
            "max_findings": 2,
            "max_output_tokens": 768,
        }
    )
    prompt = baseline.instructions if options.profile == "phase9" else instructions
    merge = baseline.consolidate if options.profile == "phase9" else consolidate
    config = {
        "datasetVersion": dataset.version,
        "datasetSha256": hashlib.sha256(DATA.read_bytes()).hexdigest(),
        "provider": options.provider,
        "profile": options.profile,
        "model": (settings.groq_model if provider == "groq" else settings.gemini_model)
        if live
        else Deterministic.model,
        "agents": list(agents),
        "cases": [case.id for case in chosen],
        "attempts": 1,
        "maxFindings": 2,
        "outputTokenLimit": 768,
        "paceSeconds": options.pace,
        "maxRequests": options.max_requests,
        "maxTokens": options.max_tokens,
        "deadlines": [
            settings.attempt_timeout,
            settings.agent_timeout,
            settings.review_timeout,
        ],
        "baseline": BASELINE,
        "promptSha256": hashlib.sha256(
            "\n".join(prompt(agent, 2, OUTPUT_SCHEMA) for agent in agents).encode()
        ).hexdigest(),
        "groqOutputMode": settings.groq_output_mode if provider == "groq" else None,
    }
    schema_bytes = len(json.dumps(OUTPUT_SCHEMA, separators=(",", ":")).encode())
    input_estimates = {
        case.id: sum(
            len(
                (
                    prepare(request_for(case, agents)) + prompt(agent, 2, OUTPUT_SCHEMA)
                ).encode()
            )
            + schema_bytes
            for agent in agents
        )
        for case in chosen
    }
    estimates = {
        key: amount + 768 * len(agents) for key, amount in input_estimates.items()
    }
    if any(value > 7600 for value in estimates.values()) and live:
        raise SystemExit(
            "A selected case exceeds the conservative per-minute token reservation"
        )
    print(
        json.dumps(
            {
                "plan": config,
                "cases": len(chosen),
                "estimatedTokens": sum(estimates.values()),
                "estimatedInputTokens": sum(input_estimates.values()),
                "maximumOutputTokens": 768 * len(agents) * len(chosen),
                "generationRequests": len(chosen) * len(agents),
            }
        )
    )
    if options.plan:
        return
    out = options.out
    out.mkdir(parents=True, exist_ok=True)
    path = out / "checkpoint.json"
    if options.score_only and not path.exists():
        raise SystemExit("No checkpoint to score")
    lock = out / ".evaluation.lock"
    try:
        descriptor = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        raise SystemExit(
            "Checkpoint is locked. Confirm the prior process has stopped before removing the lock."
        ) from None
    os.close(descriptor)
    try:
        checkpoint: dict[str, Any] = (
            json.loads(path.read_text())
            if path.exists()
            else {
                "config": config,
                "startedAt": datetime.now(UTC).isoformat(),
                "reservedRequests": 0,
                "reservedTokens": 0,
                "lastStarted": 0,
                "resumeAt": 0,
                "results": {},
            }
        )
        if checkpoint["config"] != config:
            raise SystemExit("Checkpoint configuration differs")
        judgments = (
            json.loads(options.adjudication.read_text()) if options.adjudication else {}
        )
        if options.score_only:
            reports(out, checkpoint, cases, judgments)
            return
        async with httpx.AsyncClient(
            timeout=settings.attempt_timeout, trust_env=False, follow_redirects=False
        ) as client:
            providers = configured_providers(settings, client)
            if live and provider not in providers:
                raise SystemExit("Selected provider is unconfigured")
            for case in chosen:
                if case.id in checkpoint["results"]:
                    continue
                estimate = estimates[case.id]
                if (
                    checkpoint["reservedRequests"] + len(agents) > options.max_requests
                    or checkpoint["reservedTokens"] + estimate > options.max_tokens
                ):
                    print("Budget exhausted before dispatch")
                    break
                if live:
                    wait = (
                        max(
                            checkpoint["resumeAt"],
                            checkpoint["lastStarted"] + options.pace,
                        )
                        - time.time()
                    )
                    if wait > 0:
                        await asyncio.sleep(wait)
                checkpoint["reservedRequests"] += len(agents)
                checkpoint["reservedTokens"] += estimate
                checkpoint["lastStarted"] = time.time()
                dump(path, checkpoint)
                request = request_for(case, agents)
                diagnostics: list[dict[str, object]] = []
                runner = Workflow(
                    settings,
                    providers if live else {"groq": Deterministic(case, request)},
                    diagnostics.append,
                    prompt=prompt,
                    merge=merge,
                )
                response = await runner.execute(request)
                checkpoint["results"][case.id] = {
                    "result": response.model_dump(mode="json"),
                    "diagnostics": diagnostics,
                }
                if live and any(
                    row.get("failure") == "RATE_LIMIT" for row in diagnostics
                ):
                    waits = [row.get("retryAfterSeconds") for row in diagnostics]
                    checkpoint["resumeAt"] = time.time() + max(
                        [
                            60.0,
                            *(float(v) for v in waits if isinstance(v, (float, int))),
                        ]
                    )
                    dump(path, checkpoint)
                    print(
                        "Rate limited. Resume with the same command after the checkpoint cooldown."
                    )
                    break
                dump(path, checkpoint)
                if live and any(
                    row.get("failure") in {"AUTHENTICATION", "UNAVAILABLE"}
                    for row in diagnostics
                ):
                    print(
                        "Live run stopped on authentication or service unavailability."
                    )
                    break
        reports(out, checkpoint, cases, judgments)
    finally:
        lock.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--provider",
        choices=("deterministic", "groq", "gemini"),
        default="deterministic",
    )
    parser.add_argument("--profile", choices=("phase9", "phase10"), default="phase10")
    parser.add_argument("--case", action="append", default=[])
    parser.add_argument("--agent", action="append", choices=list(Agent), default=[])
    parser.add_argument(
        "--split", choices=("development", "held-out", "all"), default="all"
    )
    parser.add_argument("--max-requests", type=int, default=120)
    parser.add_argument("--max-tokens", type=int, default=400000)
    parser.add_argument("--pace", type=int, default=60)
    parser.add_argument("--approve-live", action="store_true")
    parser.add_argument("--plan", action="store_true")
    parser.add_argument("--score-only", action="store_true")
    parser.add_argument("--adjudication", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    asyncio.run(run(parser.parse_args()))


if __name__ == "__main__":
    main()
