from collections import Counter
from pathlib import Path
from typing import TypedDict

from pydantic import BaseModel, ConfigDict

from app.review.contracts import Agent, Language, ReviewResult, Severity, Snapshot


class File(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: str
    source: str


class Issue(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    file: str
    start: int
    end: int
    category: str
    agents: tuple[Agent, ...]
    severities: tuple[Severity, ...]
    rationale: str
    conditional: bool


class Case(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    split: str
    language: Language
    files: tuple[File, ...]
    issues: tuple[Issue, ...]
    negativeControl: bool


class Dataset(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: str
    cases: tuple[Case, ...]

    @classmethod
    def load(cls, path: Path) -> "Dataset":
        dataset = cls.model_validate_json(path.read_bytes())
        if len({case.id for case in dataset.cases}) != len(dataset.cases):
            raise ValueError("duplicate case")
        for case in dataset.cases:
            files = {file.path: file for file in case.files}
            if (
                len(files) != len(case.files)
                or not files
                or case.negativeControl != (not case.issues)
                or len({issue.id for issue in case.issues}) != len(case.issues)
            ):
                raise ValueError("invalid case labels")
            for issue in case.issues:
                if (
                    issue.file not in files
                    or not issue.agents
                    or not issue.severities
                    or not 1
                    <= issue.start
                    <= issue.end
                    <= files[issue.file].source.count("\n") + 1
                ):
                    raise ValueError("invalid issue annotation")
        return dataset


class Counts(TypedDict):
    tp: int
    fp: int
    fn: int


def ratio(numeric: int, denominator: int) -> float | None:
    return numeric / denominator if denominator else None


def metrics(counts: Counts) -> dict[str, int | float | None]:
    tp, fp, fn = counts["tp"], counts["fp"], counts["fn"]
    return {
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "precision": ratio(tp, tp + fp),
        "recall": ratio(tp, tp + fn),
        "f1": ratio(2 * tp, 2 * tp + fp + fn),
    }


def score(
    case: Case,
    snapshots: tuple[Snapshot, ...],
    result: ReviewResult,
    judgments: dict[str, str | None],
) -> dict[str, object]:
    """Adjudication supplies semantic matches including conditional wording and category."""
    issues = {issue.id: issue for issue in case.issues}
    by_file = {file.fileId: file for file in snapshots}
    completed = {agent.agent for agent in result.agents if agent.status == "COMPLETED"}
    valid_references = 0
    matched: set[str] = set()
    pending = 0
    duplicates = 0
    false_positives = 0
    location_matches = 0
    severity_matches = 0
    groups: dict[str, Counter[str]] = {}
    agent_groups: dict[str, Counter[str]] = {}
    for expected in case.issues:
        groups.setdefault(expected.category, Counter())["expected"] += 1
        for agent in expected.agents:
            agent_groups.setdefault(agent, Counter())["expected"] += 1
    for finding in result.findings:
        file = by_file.get(finding.fileId)
        valid = (
            file is not None
            and file.version == finding.version
            and 1 <= finding.startLine <= finding.endLine <= file.source.count("\n") + 1
        )
        valid_references += valid
        origins = {origin.agent for origin in finding.provenance}
        for agent in origins:
            agent_groups.setdefault(agent, Counter())["predicted"] += 1
        if finding.fingerprint not in judgments:
            pending += 1
            continue
        target = judgments[finding.fingerprint]
        if target is not None and target not in issues:
            raise ValueError("unknown adjudicated issue")
        issue = issues.get(target) if target else None
        group = issue.category if issue else finding.category
        counter = groups.setdefault(group, Counter())
        counter["predicted"] += 1
        position_matches = (
            valid
            and file is not None
            and issue is not None
            and issue.file == file.path
            and max(issue.start, finding.startLine) <= min(issue.end, finding.endLine)
        )
        location_matches += bool(position_matches)
        if (
            not position_matches
            or issue is None
            or not origins.intersection(issue.agents)
        ):
            false_positives += 1
            continue
        if issue.id in matched:
            duplicates += 1
            false_positives += 1
            continue
        matched.add(issue.id)
        severity_matches += finding.severity in issue.severities
        counter["tp"] += 1
        for agent in origins.intersection(issue.agents):
            agent_groups[agent]["tp"] += 1
    conditional_expected = sum(
        bool(completed.intersection(issue.agents)) for issue in case.issues
    )
    counts: Counts = {
        "tp": len(matched),
        "fp": false_positives,
        "fn": len(issues) - len(matched),
    }
    return {
        "pendingJudgments": pending,
        "score": metrics(counts) if not pending else None,
        "conditionalRecall": ratio(len(matched), conditional_expected)
        if not pending
        else None,
        "successfulAgentIssueCount": conditional_expected,
        "validReferences": valid_references,
        "locationMatches": location_matches if not pending else None,
        "severityMatches": severity_matches if not pending else None,
        "duplicates": duplicates if not pending else None,
        "negativeFalseAlarm": bool(false_positives)
        if case.negativeControl and not pending
        else None,
        "categories": {
            key: group_metrics(value) for key, value in sorted(groups.items())
        }
        if not pending
        else None,
        "agents": {
            key: group_metrics(value) for key, value in sorted(agent_groups.items())
        }
        if not pending
        else None,
    }


def group_metrics(group: Counter[str]) -> dict[str, int | float | None]:
    return metrics(
        {
            "tp": group["tp"],
            "fp": group["predicted"] - group["tp"],
            "fn": group["expected"] - group["tp"],
        }
    )
