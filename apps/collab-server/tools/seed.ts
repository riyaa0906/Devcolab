import { connectionUrl } from "../src/infra/connection-url.js";
import { createDatabase } from "../src/infra/database.js";

const ownerId = "d2c01000-0000-4000-8000-000000000001";
const reviewerId = "d2c01000-0000-4000-8000-000000000002";
const sessionId = "d2c02000-0000-4000-8000-000000000001";
const fileId = "d2c03000-0000-4000-8000-000000000001";
const commentId = "d2c04000-0000-4000-8000-000000000001";
const reviewId = "d2c05000-0000-4000-8000-000000000001";
const agentRunId = "d2c06000-0000-4000-8000-000000000001";
const findingId = "d2c07000-0000-4000-8000-000000000001";
const startedAt = new Date("2026-01-01T00:00:00Z");
const completedAt = new Date("2026-01-01T00:01:00Z");
if (process.env.NODE_ENV === "production")
  throw new Error("Development seed is disabled in production");

const url = connectionUrl("DATABASE_URL");
if (!url) throw new Error("DATABASE_URL is required");
const db = createDatabase(url);

try {
  await db.$transaction(async (tx) => {
    await tx.user.createMany({
      data: [
        {
          id: ownerId,
          email: "devcolab-owner@example.invalid",
          displayName: "Demo Owner",
          passwordHash: "!seed-login-disabled",
        },
        {
          id: reviewerId,
          email: "devcolab-reviewer@example.invalid",
          displayName: "Demo Reviewer",
          passwordHash: "!seed-login-disabled",
        },
      ],
      skipDuplicates: true,
    });
    await tx.reviewSession.createMany({
      data: { id: sessionId, title: "Review a sample helper", ownerId },
      skipDuplicates: true,
    });
    await tx.sessionMember.createMany({
      data: [
        { sessionId, userId: ownerId },
        { sessionId, userId: reviewerId },
      ],
      skipDuplicates: true,
    });
    const path = "src/example.ts";
    await tx.codeFile.createMany({
      data: { id: fileId, sessionId, path },
      skipDuplicates: true,
    });
    await tx.fileRevision.createMany({
      data: {
        sessionId,
        fileId,
        version: 1,
        path,
        language: "typescript",
        source:
          "export function firstLabel(labels: string[]) {\n  return labels[0].trim();\n}\n",
      },
      skipDuplicates: true,
    });
    await tx.comment.createMany({
      data: {
        id: commentId,
        sessionId,
        fileId,
        version: 1,
        authorId: reviewerId,
        startLine: 2,
        endLine: 2,
        content: "What happens with an empty array?",
      },
      skipDuplicates: true,
    });
    await tx.aIReview.createMany({
      data: {
        id: reviewId,
        sessionId,
        requestedById: ownerId,
        status: "COMPLETED",
        createdAt: startedAt,
        startedAt,
        completedAt,
      },
      skipDuplicates: true,
    });
    await tx.aIReviewFile.createMany({
      data: { reviewId, sessionId, fileId, version: 1 },
      skipDuplicates: true,
    });
    await tx.agentRun.createMany({
      data: {
        id: agentRunId,
        reviewId,
        type: "BUG_DETECTION",
        status: "COMPLETED",
        startedAt,
        completedAt,
      },
      skipDuplicates: true,
    });
    await tx.finding.createMany({
      data: {
        id: findingId,
        reviewId,
        agentRunId,
        fileId,
        category: "empty-input",
        severity: "MEDIUM",
        title: "Empty input throws",
        explanation: "An empty array has no first label.",
        remediation: "Handle empty arrays before trimming.",
        startLine: 2,
        endLine: 2,
      },
      skipDuplicates: true,
    });
  });
  const counts = await db.$transaction([
    db.user.count({ where: { id: { in: [ownerId, reviewerId] } } }),
    db.reviewSession.count({ where: { id: sessionId } }),
    db.sessionMember.count({ where: { sessionId } }),
    db.codeFile.count({ where: { sessionId } }),
    db.fileRevision.count({ where: { sessionId } }),
    db.comment.count({ where: { id: commentId } }),
    db.aIReview.count({ where: { id: reviewId } }),
    db.aIReviewFile.count({ where: { reviewId } }),
    db.agentRun.count({ where: { id: agentRunId } }),
    db.finding.count({ where: { id: findingId } }),
  ]);
  const models = [
    "users",
    "sessions",
    "memberships",
    "files",
    "revisions",
    "comments",
    "reviews",
    "snapshots",
    "agentRuns",
    "findings",
  ];
  console.log(
    JSON.stringify(
      Object.fromEntries(models.map((model, index) => [model, counts[index]])),
    ),
  );
} finally {
  await db.$disconnect();
}
