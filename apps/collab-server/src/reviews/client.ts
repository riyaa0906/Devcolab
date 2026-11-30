import type {
  AIReviewExecutionRequest,
  AIReviewExecutionResult,
} from "@devcolab/shared-types";
import { z } from "zod";
import { agents, id, severities, version } from "../core/validation.js";

const count = z.number().int().min(0).max(2147483647);
const failure = z.enum([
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
]);
const stamp = z.iso.datetime({ offset: true }).nullable().optional();
const attempt = z.strictObject({
  number: version,
  provider: z.enum(["gemini", "groq"]),
  model: z
    .string()
    .regex(/^[a-zA-Z0-9_.-]{1,100}(?:\/[a-zA-Z0-9_.-]{1,100})?$/),
  durationMs: count,
  startedAt: stamp,
  completedAt: stamp,
  failure: failure.nullable(),
  inputTokens: count.nullable(),
  outputTokens: count.nullable(),
});
const outcome = z.strictObject({
  agent: z.enum(agents),
  runId: id,
  status: z.enum(["COMPLETED", "FAILED", "TIMED_OUT"]),
  attempts: z.array(attempt).max(3),
  failure: failure.nullable(),
});
const prose = (limit: number) =>
  z
    .string()
    .min(1)
    .max(limit)
    .refine((value) => !!value.trim() && !value.includes("\0"));
const finding = z.strictObject({
  fileId: id,
  version,
  category: z
    .string()
    .max(64)
    .regex(/^[a-z][a-z0-9_-]*$/),
  severity: z.enum(severities),
  title: prose(160),
  explanation: prose(2000),
  remediation: prose(3000),
  startLine: version,
  endLine: version,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  provenance: z
    .array(
      z.strictObject({ agent: z.enum(agents), runId: id, attempt: version }),
    )
    .min(1)
    .max(4),
});
const result = z.strictObject({
  reviewId: id,
  executionId: id,
  status: z.enum(["COMPLETED", "PARTIAL", "FAILED", "TIMED_OUT"]),
  durationMs: count,
  agents: z.array(outcome).min(1).max(4),
  findings: z.array(finding).max(80),
  severityCounts: z.record(z.enum(severities), count),
});

export class ReviewClientError extends Error {
  constructor(
    readonly code:
      | "AI_AUTHENTICATION"
      | "AI_INVALID_RESPONSE"
      | "AI_INVALID_REQUEST"
      | "AI_PROVIDER_UNCONFIGURED"
      | "AI_UNAVAILABLE"
      | "AI_TIMEOUT"
      | "AI_RATE_LIMIT",
    readonly retryable = false,
    readonly retryAfterMs = 0,
  ) {
    super(code);
  }
}

const malformed = () => new ReviewClientError("AI_INVALID_RESPONSE");

export function validateResult(
  value: unknown,
  request: AIReviewExecutionRequest,
): AIReviewExecutionResult {
  const parsed = result.safeParse(value);
  if (!parsed.success) throw malformed();
  const data = parsed.data;
  const expectedAgents = request.agents ?? agents;
  if (
    data.reviewId !== request.reviewId ||
    data.executionId !== request.executionId ||
    data.agents.length !== expectedAgents.length ||
    new Set(data.agents.map((item) => item.agent)).size !==
      expectedAgents.length ||
    new Set(data.agents.map((item) => item.runId)).size !==
      expectedAgents.length
  )
    throw malformed();
  for (const item of data.agents) {
    const completed = item.status === "COMPLETED";
    if (
      !expectedAgents.includes(item.agent) ||
      item.attempts.length > (request.attemptLimit ?? 3) ||
      completed !== (item.failure === null) ||
      (completed &&
        (!item.attempts.length || item.attempts.at(-1)?.failure !== null)) ||
      item.attempts.some(
        (entry, i) =>
          entry.number !== i + 1 ||
          (entry.failure === null &&
            (!completed || i !== item.attempts.length - 1)) ||
          (entry.startedAt &&
            entry.completedAt &&
            Date.parse(entry.startedAt) > Date.parse(entry.completedAt)),
      )
    )
      throw malformed();
  }
  const successful = data.agents.filter(
    (item) => item.status === "COMPLETED",
  ).length;
  if (
    data.status !== "TIMED_OUT" &&
    data.status !==
      (successful === data.agents.length
        ? "COMPLETED"
        : successful
          ? "PARTIAL"
          : "FAILED")
  )
    throw malformed();

  const fingerprints = new Set<string>();
  for (const item of data.findings) {
    const file = request.files.find(
      (candidate) => candidate.fileId === item.fileId,
    );
    if (
      !file ||
      file.version !== item.version ||
      !file.source.trim() ||
      item.startLine > item.endLine ||
      item.endLine > file.source.split("\n").length ||
      fingerprints.has(item.fingerprint) ||
      new Set(item.provenance.map((origin) => origin.runId)).size !==
        item.provenance.length
    )
      throw malformed();
    fingerprints.add(item.fingerprint);
    for (const origin of item.provenance) {
      const run = data.agents.find(
        (candidate) =>
          candidate.agent === origin.agent && candidate.runId === origin.runId,
      );
      if (
        run?.status !== "COMPLETED" ||
        !run.attempts.some(
          (entry) => entry.number === origin.attempt && entry.failure === null,
        )
      )
        throw malformed();
    }
  }
  if (
    severities.some(
      (severity) =>
        data.severityCounts[severity] !==
        data.findings.filter((item) => item.severity === severity).length,
    )
  )
    throw malformed();
  return data;
}

async function readJson(response: Response, limit: number): Promise<unknown> {
  const type = response.headers
    .get("content-type")
    ?.split(";", 1)[0]
    .trim()
    .toLowerCase();
  if (!response.body || type !== "application/json") {
    await response.body?.cancel();
    throw malformed();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw malformed();
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw malformed();
  }
}

export function aiClient(
  { url, secret }: { url: URL; secret: string },
  timeout: number,
) {
  return async (request: AIReviewExecutionRequest) => {
    const signal = AbortSignal.timeout(timeout);
    try {
      const response = await fetch(url, {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          Authorization: `Bearer ${secret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(request),
      });
      if (!response.ok) {
        if (response.status === 503) {
          const detail = await readJson(response, 1024).catch(() => null);
          if (
            z
              .object({ detail: z.literal("PROVIDER_UNCONFIGURED") })
              .safeParse(detail).success
          )
            throw new ReviewClientError("AI_PROVIDER_UNCONFIGURED");
          throw new ReviewClientError("AI_UNAVAILABLE", true);
        }
        await response.body?.cancel();
        if ([401, 403].includes(response.status))
          throw new ReviewClientError("AI_AUTHENTICATION");
        if (response.status === 429) {
          const header = response.headers.get("retry-after");
          const seconds = Number(header);
          const delay = Number.isFinite(seconds)
            ? seconds * 1000
            : Date.parse(header ?? "") - Date.now();
          throw new ReviewClientError(
            "AI_RATE_LIMIT",
            true,
            Number.isFinite(delay) ? Math.max(0, delay) : 0,
          );
        }
        if (response.status >= 500)
          throw new ReviewClientError("AI_UNAVAILABLE", true);
        throw new ReviewClientError("AI_INVALID_REQUEST");
      }
      return validateResult(await readJson(response, 2_000_000), request);
    } catch (error) {
      if (error instanceof ReviewClientError) throw error;
      throw signal.aborted
        ? new ReviewClientError("AI_TIMEOUT", true)
        : new ReviewClientError("AI_UNAVAILABLE", true);
    }
  };
}

export type ReviewClient = ReturnType<typeof aiClient>;
