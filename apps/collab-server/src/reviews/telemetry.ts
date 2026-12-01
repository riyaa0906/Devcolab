type Event =
  | "review_accepted"
  | "review_dispatched"
  | "review_claimed"
  | "review_budget_deferred"
  | "review_http_finished"
  | "review_result_persisted"
  | "review_retry_scheduled"
  | "review_terminal_failure";

type Fields = {
  reviewId: string;
  executionId?: string;
  durationMs?: number;
  queueWaitMs?: number;
  attempt?: number;
  status?: string;
  failure?: string;
  findings?: number;
  estimatedTokens?: number;
};

export function reviewTelemetry(event: Event, fields: Fields) {
  if (process.env.AI_REVIEW_LOG_JSON !== "1") return;
  // Emit only explicitly selected fields, even when an upstream object is passed.
  const {
    reviewId,
    executionId,
    durationMs,
    queueWaitMs,
    attempt,
    status,
    failure,
    findings,
    estimatedTokens,
  } = fields;
  console.info(
    JSON.stringify({
      time: new Date().toISOString(),
      service: "collab-server",
      event,
      reviewId,
      executionId,
      durationMs,
      queueWaitMs,
      attempt,
      status,
      failure,
      findings,
      estimatedTokens,
    }),
  );
}
