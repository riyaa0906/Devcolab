export type SessionStatus = "ACTIVE" | "CLOSED" | "ARCHIVED";
export type ParticipantRole = "REVIEWER" | "VIEWER";
export type ReviewStatus =
  "QUEUED" | "RUNNING" | "COMPLETED" | "PARTIAL" | "FAILED" | "CANCELLED";
export type AgentStatus =
  "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
export type AgentType =
  "BUG_DETECTION" | "SECURITY_ANALYSIS" | "CODE_QUALITY" | "TEST_GENERATION";
export type Severity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "INFO";
type Timestamp = string;

export interface Page<T> {
  items: T[];
  page: { offset: number; limit: number; nextOffset: number | null };
}

export interface SessionSummary {
  id: string;
  title: string;
  description: string | null;
  ownerId: string;
  status: SessionStatus;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}
export type SessionDetail = SessionSummary;

export interface Participant {
  userId: string;
  role: ParticipantRole;
  joinedAt: Timestamp;
  user: { displayName: string };
}

export interface RevisionMetadata {
  version: number;
  path: string;
  language: string;
  createdAt: Timestamp;
}
export interface Revision extends RevisionMetadata {
  source: string;
}

export interface CodeFileMetadata<
  R extends RevisionMetadata = RevisionMetadata,
> {
  id: string;
  path: string;
  archivedAt: Timestamp | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  currentRevision: R;
}

export interface InlineComment {
  id: string;
  fileId: string;
  version: number;
  authorId: string;
  startLine: number;
  endLine: number;
  content: string;
  resolved: boolean;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  author: { user: { displayName: string } };
}

export interface ReviewSummary {
  id: string;
  sessionId: string;
  status: ReviewStatus;
  createdAt: Timestamp;
  startedAt: Timestamp | null;
  completedAt: Timestamp | null;
}
export interface ReviewDetail extends ReviewSummary {
  selectedAgents?: AgentType[];
  progress?: string | null;
  failure?: string | null;
  findings: { severity: Severity; count: number }[];
  executions: { status: AgentStatus; count: number }[];
}
export interface AgentExecution {
  id: string;
  type: AgentType;
  failure?: string | null;
  provider?: string | null;
  model?: string | null;
  durationMs?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  status: AgentStatus;
  attempt: number;
  startedAt: Timestamp | null;
  completedAt: Timestamp | null;
}
export interface ReviewFinding {
  id: string;
  fileId: string;
  category: string;
  severity: Severity;
  title: string;
  explanation: string;
  remediation: string | null;
  startLine: number;
  endLine: number;
  agentRun: { id: string; type: AgentType };
  reviewedFile: { version: number };
  fingerprint?: string | null;
  provenance?:
    | {
        agent: AgentType;
        runId: string;
        attempt: number;
        agentRunId: string;
        version: number;
      }[]
    | null;
}
export interface ReviewedFile {
  fileId: string;
  version: number;
  revision: { path: string; language: string };
}
export interface Dashboard {
  owned: number;
  shared: number;
  active: number;
  archived: number;
  closed: number;
  files: number;
  reviews: number;
  openComments: number;
  recentSessions: SessionSummary[];
  recentReviews: ReviewSummary[];
}

export interface EditFileRequest {
  expectedRevision: number;
  path?: string;
  language?: string;
  source?: string;
}
