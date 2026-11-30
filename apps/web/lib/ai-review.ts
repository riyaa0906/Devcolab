import type {
  AgentType,
  AIReviewOptions,
  AIReviewSubmission,
} from "@devcolab/shared-types";
import { ApiError } from "./api";

export const agentLabels: Record<AgentType, string> = {
  BUG_DETECTION: "Bug Detection",
  SECURITY_ANALYSIS: "Security Analysis",
  CODE_QUALITY: "Code Quality",
  TEST_GENERATION: "Test Generation",
};
export const reviewAgents = Object.keys(agentLabels) as AgentType[];

type Candidate = AIReviewOptions["files"][number];

export function selectionFits(
  options: AIReviewOptions,
  files: Candidate[],
  agents: number,
) {
  const bytes = files.reduce(
    (total, file) => total + file.sourceBytes + file.pathBytes,
    0,
  );
  return (
    files.length > 0 &&
    files.length <= options.maxFiles &&
    agents > 0 &&
    agents <= options.maxAgents &&
    files.every((file) => file.sourceBytes <= options.maxFileBytes) &&
    bytes <= options.maxBytes &&
    agents * (900 + bytes + 70 * files.length + options.outputTokens) <=
      options.maxTokens
  );
}

export function submissionFingerprint(input: AIReviewSubmission) {
  return JSON.stringify({
    files: [...input.files].sort((a, b) => a.fileId.localeCompare(b.fileId)),
    agents: [...(input.agents ?? reviewAgents)].sort(),
  });
}

export function reviewKey(
  input: AIReviewSubmission,
  pending: Map<string, string>,
  uuid: () => string,
) {
  const fingerprint = submissionFingerprint(input);
  const key = pending.get(fingerprint) ?? uuid();
  pending.set(fingerprint, key);
  return { fingerprint, key };
}

export function reviewError(error: unknown) {
  if (error instanceof ApiError) {
    const messages: Record<string, string> = {
      REVISION_CONFLICT:
        "A selected file changed. Reopen the review dialog to confirm the latest saved revisions.",
      INVALID_LIFECYCLE: "This workspace is closed or archived.",
      RESOURCE_LIMIT:
        "Review capacity or provider budget was reached. Try fewer files or agents, or wait for active reviews.",
      CONFLICT: "This review request conflicts with an earlier submission.",
      NOT_FOUND: "A selected file is no longer available in this workspace.",
      SERVICE_UNAVAILABLE:
        "DevColab could not confirm the request. Retry with the same selection to reuse its request key.",
      INVALID_REQUEST: "Check the selected files and agents.",
      UNAUTHORIZED: "Sign in again to submit a review.",
      FORBIDDEN: "You no longer have permission to submit reviews.",
    };
    return messages[error.code] ?? error.message;
  }
  return "Review submission could not be confirmed.";
}

export const inProgress = (status?: string) =>
  status === "QUEUED" || status === "RUNNING";

export function reviewMessage(
  status: string,
  progress?: string | null,
  failure?: string | null,
) {
  if (progress === "ACCEPTED") return "Accepted. Waiting for queue dispatch.";
  if (progress === "BUDGET_DEFERRED") return "Waiting for provider budget.";
  if (progress === "RETRY_WAIT") return "Waiting to retry execution.";
  if (status === "QUEUED") return "Queued. Waiting for a worker.";
  if (status === "RUNNING") return "Review is running.";
  if (status === "PARTIAL")
    return "Some agents did not complete. Available findings are shown below.";
  if (status === "FAILED")
    return failure === "REVIEW_DEADLINE"
      ? "Review timed out."
      : failure === "AI_PROVIDER_UNCONFIGURED"
        ? "AI providers are unavailable. Ask the workspace administrator to check the service."
        : "Review failed. No findings were produced.";
  if (status === "CANCELLED") return "Review was cancelled.";
  return "Review completed.";
}
