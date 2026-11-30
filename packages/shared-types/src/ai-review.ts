import type { AgentType, ReviewStatus, Severity } from "./core.js";

export type AIProvider = "gemini" | "groq";

export type AIReviewLanguage =
  | "plaintext"
  | "typescript"
  | "javascript"
  | "jsx"
  | "tsx"
  | "python"
  | "json"
  | "markdown"
  | "html"
  | "css"
  | "sql"
  | "bash"
  | "yaml"
  | "go"
  | "rust"
  | "java"
  | "c"
  | "cpp"
  | "csharp"
  | "ruby"
  | "php"
  | "xml"
  | "toml";

export interface AIReviewSnapshot {
  fileId: string;
  version: number;
  path: string;
  language: AIReviewLanguage;
  source: string;
}

export interface AIReviewExecutionRequest {
  reviewId: string;
  executionId: string;
  files: AIReviewSnapshot[];
  agents?: AgentType[];
  outputTokenLimit?: number;
  attemptLimit?: number;
}

export type AIReviewFailure =
  | "AUTHENTICATION"
  | "RATE_LIMIT"
  | "TIMEOUT"
  | "UNAVAILABLE"
  | "INVALID_REQUEST"
  | "MALFORMED_OUTPUT"
  | "REFUSAL"
  | "INTERNAL"
  | "REVIEW_DEADLINE"
  | "INPUT_LIMIT";

export interface AIReviewAttempt {
  number: number;
  provider: AIProvider;
  model: string;
  durationMs: number;
  startedAt?: string | null;
  completedAt?: string | null;
  failure: AIReviewFailure | null;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface AIReviewProvenance {
  agent: AgentType;
  runId: string;
  attempt: number;
}

export interface AIReviewAgentOutcome {
  agent: AgentType;
  runId: string;
  status: "COMPLETED" | "FAILED" | "TIMED_OUT";
  attempts: AIReviewAttempt[];
  failure: AIReviewFailure | null;
}

export interface AIReviewExecutionFinding {
  fileId: string;
  version: number;
  category: string;
  severity: Severity;
  title: string;
  explanation: string;
  remediation: string;
  startLine: number;
  endLine: number;
  provenance: AIReviewProvenance[];
  fingerprint: string;
}

export interface AIReviewExecutionResult {
  reviewId: string;
  executionId: string;
  status: "COMPLETED" | "PARTIAL" | "FAILED" | "TIMED_OUT";
  durationMs: number;
  agents: AIReviewAgentOutcome[];
  findings: AIReviewExecutionFinding[];
  severityCounts: Record<Severity, number>;
}

export interface AIReviewProgress {
  event:
    | "review_started"
    | "agent_started"
    | "agent_retrying"
    | "agent_completed"
    | "agent_failed"
    | "finding_validation_completed"
    | "consolidation_completed"
    | "review_completed"
    | "review_failed";
  reviewId: string;
  executionId: string;
  agent: AgentType | null;
  runId: string | null;
  attempt: number | null;
  failure: AIReviewFailure | null;
  count: number | null;
}

export interface AIReviewSubmission {
  files: { fileId: string; expectedRevision?: number }[];
  agents?: AgentType[];
}

export interface AIReviewAcceptance {
  reviewId: string;
  status: ReviewStatus;
}

export interface AIReviewOptions {
  maxFiles: number;
  maxBytes: number;
  maxFileBytes: number;
  maxTokens: number;
  maxAgents: number;
  outputTokens: number;
  files: {
    fileId: string;
    path: string;
    version: number;
    sourceBytes: number;
    pathBytes: number;
  }[];
}
