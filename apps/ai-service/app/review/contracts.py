import re
from datetime import datetime
from enum import StrEnum
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_SOURCE = 24_000
MAX_TOTAL = 48_000
Language = Literal[
    "plaintext",
    "typescript",
    "javascript",
    "jsx",
    "tsx",
    "python",
    "json",
    "markdown",
    "html",
    "css",
    "sql",
    "bash",
    "yaml",
    "go",
    "rust",
    "java",
    "c",
    "cpp",
    "csharp",
    "ruby",
    "php",
    "xml",
    "toml",
]


class Agent(StrEnum):
    BUG_DETECTION = "BUG_DETECTION"
    SECURITY_ANALYSIS = "SECURITY_ANALYSIS"
    CODE_QUALITY = "CODE_QUALITY"
    TEST_GENERATION = "TEST_GENERATION"


class Severity(StrEnum):
    CRITICAL = "CRITICAL"
    HIGH = "HIGH"
    MEDIUM = "MEDIUM"
    LOW = "LOW"
    INFO = "INFO"


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Snapshot(Contract):
    fileId: UUID
    version: Annotated[int, Field(strict=True, ge=1, le=2147483647)]
    path: Annotated[str, Field(min_length=1, max_length=240)]
    language: Language
    source: Annotated[str, Field(max_length=MAX_SOURCE, repr=False)]

    @field_validator("path")
    @classmethod
    def check_path(cls, value: str) -> str:
        for segment in value.split("/"):
            if (
                not re.fullmatch(r"[a-zA-Z0-9_.-]+", segment)
                or segment.endswith(".")
                or re.match(
                    r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", segment, re.I
                )
            ):
                raise ValueError("invalid relative path")
        return value

    @field_validator("source")
    @classmethod
    def check_source(cls, value: str) -> str:
        if "\x00" in value or len(value.encode()) > MAX_SOURCE:
            raise ValueError("invalid source size or encoding")
        return value


class ReviewRequest(Contract):
    reviewId: UUID
    executionId: UUID
    files: Annotated[tuple[Snapshot, ...], Field(min_length=1, max_length=8)]
    agents: Annotated[tuple[Agent, ...], Field(min_length=1, max_length=4)] = tuple(
        Agent
    )

    outputTokenLimit: Annotated[int, Field(strict=True, ge=256, le=2048)] | None = None
    attemptLimit: Annotated[int, Field(strict=True, ge=1, le=3)] | None = None

    @model_validator(mode="after")
    def check_limits(self) -> "ReviewRequest":
        if len({file.fileId for file in self.files}) != len(self.files):
            raise ValueError("duplicate file identifier")
        if len(set(self.agents)) != len(self.agents):
            raise ValueError("duplicate agent")
        if sum(len(file.source.encode()) for file in self.files) > MAX_TOTAL:
            raise ValueError("review source exceeds byte limit")
        return self


class DraftFinding(Contract):
    fileId: UUID
    version: Annotated[int, Field(strict=True, ge=1, le=2147483647)]
    category: Annotated[
        str, Field(min_length=1, max_length=64, pattern=r"^[a-z][a-z0-9_-]*$")
    ]
    severity: Severity
    title: Annotated[str, Field(min_length=1, max_length=160)]
    explanation: Annotated[str, Field(min_length=1, max_length=2000)]
    remediation: Annotated[str, Field(min_length=1, max_length=3000)]
    startLine: Annotated[int, Field(strict=True, ge=1)]
    endLine: Annotated[int, Field(strict=True, ge=1)]

    @field_validator("category", mode="before")
    @classmethod
    def normalize_category(cls, value: object) -> object:
        if isinstance(value, str) and len(value) <= 64:
            return re.sub(r"[ _-]+", "-", value.strip(" ").lower())
        return value


class DraftOutput(Contract):
    findings: Annotated[tuple[DraftFinding, ...], Field(max_length=20)]


class Provenance(Contract):
    agent: Agent
    runId: UUID
    attempt: int


class Finding(DraftFinding):
    provenance: tuple[Provenance, ...]
    fingerprint: str


Failure = Literal[
    "AUTHENTICATION",
    "RATE_LIMIT",
    "TIMEOUT",
    "UNAVAILABLE",
    "INVALID_REQUEST",
    "MALFORMED_OUTPUT",
    "REFUSAL",
    "INTERNAL",
    "REVIEW_DEADLINE",
    "INPUT_LIMIT",
]
ProviderName = Literal["gemini", "groq"]


class Attempt(Contract):
    number: int
    provider: ProviderName
    model: str
    durationMs: int
    startedAt: datetime | None = None
    completedAt: datetime | None = None
    failure: Failure | None = None
    inputTokens: int | None = None
    outputTokens: int | None = None


class Outcome(Contract):
    agent: Agent
    runId: UUID
    status: Literal["COMPLETED", "FAILED", "TIMED_OUT"]
    attempts: tuple[Attempt, ...]
    failure: Failure | None = None


class Progress(Contract):
    event: Literal[
        "review_started",
        "agent_started",
        "agent_retrying",
        "agent_completed",
        "agent_failed",
        "finding_validation_completed",
        "consolidation_completed",
        "review_completed",
        "review_failed",
    ]
    reviewId: UUID
    executionId: UUID
    agent: Agent | None = None
    runId: UUID | None = None
    attempt: int | None = None
    failure: Failure | None = None
    count: int | None = None


class ReviewResult(Contract):
    reviewId: UUID
    executionId: UUID
    status: Literal["COMPLETED", "PARTIAL", "FAILED", "TIMED_OUT"]
    durationMs: int
    agents: tuple[Outcome, ...]
    findings: tuple[Finding, ...]
    severityCounts: dict[Severity, int]
