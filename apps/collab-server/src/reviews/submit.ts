import type { AIReviewOptions } from "@devcolab/shared-types";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { AuthError } from "../auth/errors.js";
import { capacity, missing, type Workspace } from "../core/access.js";
import {
  agents as agentTypes,
  filePath,
  id,
  languages,
  version,
} from "../core/validation.js";
import type { ReviewSettings } from "./settings.js";

export const submissionKey = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const submission = z
  .strictObject({
    files: z
      .array(
        z.strictObject({ fileId: id, expectedRevision: version.optional() }),
      )
      .min(1)
      .max(8),
    agents: z
      .array(z.enum(agentTypes))
      .min(1)
      .max(4)
      .default([...agentTypes]),
  })
  .refine(
    ({ files, agents }) =>
      new Set(files.map((file) => file.fileId.toLowerCase())).size ===
        files.length && new Set(agents).size === agents.length,
  );

export const activeReviewStatuses = ["QUEUED", "RUNNING"] as const;

export async function submitReview(
  { tx, sessionId, userId }: Workspace,
  key: string,
  input: z.output<typeof submission>,
  settings: ReviewSettings,
) {
  const files = input.files
    .map((file) => ({ ...file, fileId: file.fileId.toLowerCase() }))
    .sort((a, b) => a.fileId.localeCompare(b.fileId));
  const agents = [...input.agents].sort();
  const requestHash = createHash("sha256")
    .update(JSON.stringify({ files, agents }))
    .digest("hex");
  // Serialize admission across sessions for global and per-user limits.
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(781204, 1)`;
  const existing = await tx.aIReview.findUnique({
    where: {
      sessionId_requestedById_submissionKey: {
        sessionId,
        requestedById: userId,
        submissionKey: key,
      },
    },
    select: { id: true, status: true, requestHash: true },
  });
  if (existing) {
    if (existing.requestHash !== requestHash)
      throw new AuthError(
        409,
        "CONFLICT",
        "Idempotency key already used for a different request",
      );
    return { reviewId: existing.id, status: existing.status };
  }

  const status = { in: [...activeReviewStatuses] };
  if (
    (await tx.aIReview.count({
      where: { status, submissionKey: { not: null } },
    })) >= settings.global ||
    (await tx.aIReview.count({
      where: { status, requestedById: userId, submissionKey: { not: null } },
    })) >= settings.perUser
  )
    throw capacity();

  const snapshots = await tx.codeFile.findMany({
    where: {
      sessionId,
      id: { in: files.map((file) => file.fileId) },
      archivedAt: null,
    },
    select: {
      id: true,
      revisions: {
        take: 1,
        orderBy: { version: "desc" },
        select: { version: true, path: true, language: true, source: true },
      },
    },
  });
  if (snapshots.length !== files.length) throw missing();
  let bytes = 0;
  const references = snapshots.map((file) => {
    const revision = file.revisions[0];
    if (!revision) throw missing();
    const expected = files.find(
      (candidate) => candidate.fileId === file.id,
    )?.expectedRevision;
    if (expected !== undefined && expected !== revision.version)
      throw new AuthError(409, "REVISION_CONFLICT", "File revision changed");
    const size = Buffer.byteLength(revision.source);
    if (
      size > 24000 ||
      !filePath.safeParse(revision.path).success ||
      !z.enum(languages).safeParse(revision.language).success
    )
      throw capacity();
    bytes += size + Buffer.byteLength(revision.path);
    return { fileId: file.id, version: revision.version };
  });
  // Deliberately conservative estimate. Each agent sends the complete context.
  const tokens =
    agents.length * (900 + bytes + 70 * files.length + settings.outputTokens);
  if (
    bytes > settings.maxBytes ||
    tokens > Math.min(settings.tokensPerMinute, settings.tokensPerDay) ||
    agents.length >
      Math.min(settings.requestsPerMinute, settings.requestsPerDay)
  )
    throw capacity();

  const reviewId = randomUUID();
  await tx.aIReview.create({
    data: {
      id: reviewId,
      sessionId,
      requestedById: userId,
      submissionKey: key,
      requestHash,
      selectedAgents: agents,
      queueJobId: reviewId,
      outputTokens: settings.outputTokens,
      tokenEstimate: tokens,
      progress: "ACCEPTED",
    },
  });
  await tx.aIReviewFile.createMany({
    data: references.map((reference) => ({
      ...reference,
      reviewId,
      sessionId,
    })),
  });
  return { reviewId, status: "QUEUED" as const };
}

export async function reviewOptions(
  { tx, sessionId }: Workspace,
  settings: ReviewSettings,
): Promise<AIReviewOptions> {
  const files = await tx.$queryRaw<AIReviewOptions["files"]>`
    SELECT f.id AS "fileId", r.path, r.version,
      octet_length(r.source) AS "sourceBytes", octet_length(r.path) AS "pathBytes"
    FROM "CodeFile" f
    CROSS JOIN LATERAL (
      SELECT path, version, source, language FROM "FileRevision"
      WHERE "sessionId" = f."sessionId" AND "fileId" = f.id
      ORDER BY version DESC LIMIT 1
    ) r
    WHERE f."sessionId" = ${sessionId}::uuid AND f."archivedAt" IS NULL
      AND r.language = ANY(${[...languages]}::text[])
    ORDER BY r.path, f.id
  `;
  return {
    maxFiles: 8,
    maxBytes: settings.maxBytes,
    maxFileBytes: 24000,
    maxTokens: Math.min(settings.tokensPerMinute, settings.tokensPerDay),
    maxAgents: Math.min(4, settings.requestsPerMinute, settings.requestsPerDay),
    outputTokens: settings.outputTokens,
    files,
  };
}
