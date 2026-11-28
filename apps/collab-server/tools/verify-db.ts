import assert from "node:assert/strict";
import { Prisma } from "../src/generated/prisma/client.js";
import { connectionUrl } from "../src/infra/connection-url.js";
import { createDatabase } from "../src/infra/database.js";

const url = connectionUrl("DATABASE_URL");
if (!url) throw new Error("DATABASE_URL is required");
const db = createDatabase(url);
const rollback = new Error("Rollback smoke-test fixtures");

try {
  await db.$transaction(async (tx) => {
    const seed = await tx.user.findUniqueOrThrow({
      where: { email: "devcolab-owner@example.invalid" },
      include: { sessions: { include: { files: true } } },
    });
    const session = seed.sessions.find((session) =>
      session.files.some((file) => file.path === "src/example.ts"),
    );
    assert.ok(session);
    const file = session.files.find((file) => file.path === "src/example.ts");
    assert.ok(file);
    const review = await tx.aIReview.findFirstOrThrow({
      where: {
        sessionId: session.id,
        requestedById: seed.id,
        files: { some: { fileId: file.id, version: 1 } },
      },
      include: { agentRuns: true },
    });
    const agent = review.agentRuns[0];
    assert.ok(agent);

    const other = await tx.user.create({
      data: {
        email: `smoke-${seed.id}@example.invalid`,
        displayName: "Synthetic smoke user",
        passwordHash: "!disabled",
      },
    });
    const foreign = await tx.reviewSession.create({
      data: { title: "Synthetic smoke session", ownerId: other.id },
    });
    await tx.sessionMember.create({
      data: { sessionId: foreign.id, userId: other.id },
    });
    const otherReview = await tx.aIReview.create({
      data: { sessionId: foreign.id, requestedById: other.id },
    });

    const foreignFile = await tx.codeFile.create({
      data: { sessionId: foreign.id, path: "sample.ts" },
    });
    await tx.fileRevision.create({
      data: {
        sessionId: foreign.id,
        fileId: foreignFile.id,
        version: 1,
        path: foreignFile.path,
        language: "typescript",
        source: "export {};",
      },
    });
    await tx.aIReviewFile.create({
      data: {
        reviewId: otherReview.id,
        sessionId: foreign.id,
        fileId: foreignFile.id,
        version: 1,
      },
    });

    async function rejects(label: string, state: string, sql: Prisma.Sql) {
      await tx.$executeRaw`SAVEPOINT verify_constraint`;
      try {
        await assert.rejects(
          tx.$executeRaw(sql),
          (error: unknown) => {
            if (
              !(error instanceof Prisma.PrismaClientKnownRequestError) ||
              error.code !== "P2010"
            ) {
              return false;
            }
            const adapter = error.meta?.driverAdapterError;
            if (!(adapter instanceof Error)) return false;
            const cause: unknown = adapter.cause;
            return (
              typeof cause === "object" &&
              cause !== null &&
              "originalCode" in cause &&
              cause.originalCode === state
            );
          },
          label,
        );
      } finally {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT verify_constraint`;
        await tx.$executeRaw`RELEASE SAVEPOINT verify_constraint`;
      }
      console.log(`${label}: rejected with SQLSTATE ${state}`);
    }

    await rejects(
      "non-normalized email",
      "23514",
      Prisma.sql`UPDATE "User" SET email = 'UPPER@example.invalid' WHERE id = ${other.id}::uuid`,
    );
    await rejects(
      "duplicate email",
      "23505",
      Prisma.sql`UPDATE "User" SET email = ${seed.email} WHERE id = ${other.id}::uuid`,
    );
    await rejects(
      "duplicate membership",
      "23505",
      Prisma.sql`INSERT INTO "SessionMember" ("sessionId", "userId") VALUES (${foreign.id}::uuid, ${other.id}::uuid)`,
    );
    await rejects(
      "duplicate session path",
      "23505",
      Prisma.sql`INSERT INTO "CodeFile" (id, "sessionId", path, "updatedAt") VALUES (${other.id}::uuid, ${session.id}::uuid, ${file.path}, CURRENT_TIMESTAMP)`,
    );
    await rejects(
      "review by non-member",
      "23503",
      Prisma.sql`UPDATE "AIReview" SET "requestedById" = ${other.id}::uuid WHERE id = ${review.id}::uuid`,
    );
    await rejects(
      "comment by non-member",
      "23503",
      Prisma.sql`UPDATE "Comment" SET "authorId" = ${other.id}::uuid WHERE "fileId" = ${file.id}::uuid`,
    );
    await rejects(
      "cross-session review snapshot",
      "23503",
      Prisma.sql`INSERT INTO "AIReviewFile" ("reviewId", "sessionId", "fileId", version) VALUES (${otherReview.id}::uuid, ${foreign.id}::uuid, ${file.id}::uuid, 1)`,
    );
    await rejects(
      "findings must match agent review",
      "23503",
      Prisma.sql`INSERT INTO "Finding" (id, "reviewId", "agentRunId", "fileId", category, severity, title, explanation, "startLine", "endLine") VALUES (${other.id}::uuid, ${otherReview.id}::uuid, ${agent.id}::uuid, ${foreignFile.id}::uuid, 'sample', 'INFO', 'Sample', 'Sample', 1, 1)`,
    );
    await rejects(
      "comment against missing revision",
      "23503",
      Prisma.sql`UPDATE "Comment" SET version = 1000 WHERE "fileId" = ${file.id}::uuid`,
    );
    await rejects(
      "invalid comment line range",
      "23514",
      Prisma.sql`UPDATE "Comment" SET "endLine" = 0 WHERE "fileId" = ${file.id}::uuid`,
    );
    await rejects(
      "invalid finding line range",
      "23514",
      Prisma.sql`UPDATE "Finding" SET "endLine" = 0 WHERE "agentRunId" = ${agent.id}::uuid`,
    );
    await rejects(
      "comment beyond revision",
      "23514",
      Prisma.sql`UPDATE "Comment" SET "endLine" = 1000 WHERE "fileId" = ${file.id}::uuid`,
    );
    await rejects(
      "finding beyond revision",
      "23514",
      Prisma.sql`UPDATE "Finding" SET "endLine" = 1000 WHERE "agentRunId" = ${agent.id}::uuid`,
    );
    await rejects(
      "revision update",
      "23514",
      Prisma.sql`UPDATE "FileRevision" SET source = 'modified' WHERE "fileId" = ${file.id}::uuid`,
    );
    await rejects(
      "snapshot deletion",
      "23514",
      Prisma.sql`DELETE FROM "AIReviewFile" WHERE "reviewId" = ${review.id}::uuid`,
    );
    await rejects(
      "review deletion with history",
      "23503",
      Prisma.sql`DELETE FROM "AIReview" WHERE id = ${review.id}::uuid`,
    );

    await tx.fileRevision.create({
      data: {
        sessionId: session.id,
        fileId: file.id,
        version: 2,
        path: file.path,
        language: "typescript",
        source: "export {};",
      },
    });
    const snapshot = await tx.aIReviewFile.findUniqueOrThrow({
      where: { reviewId_fileId: { reviewId: review.id, fileId: file.id } },
      include: { revision: true },
    });
    assert.equal(snapshot.version, 1);
    assert.match(snapshot.revision.source, /labels\[0\]/);
    console.log(
      "Historical review still resolves original source after appending revision 2",
    );
    throw rollback;
  });
} catch (error) {
  if (error !== rollback) throw error;
  console.log("Database constraint smoke fixtures rolled back");
} finally {
  await db.$disconnect();
}
