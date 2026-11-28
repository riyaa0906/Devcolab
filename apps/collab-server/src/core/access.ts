import {
  permittedReview,
  type ReviewPermission,
} from "../auth/authorization.js";
import { AuthError, forbidden } from "../auth/errors.js";
import { databaseOperation } from "../auth/sessions.js";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import type { PageInput } from "./validation.js";

export const missing = () =>
  new AuthError(404, "NOT_FOUND", "Resource not found");
export const conflict = () =>
  new AuthError(409, "CONFLICT", "Resource already exists or was modified");
export const lifecycle = () =>
  new AuthError(409, "INVALID_LIFECYCLE", "Session or file is read-only");
export const capacity = () =>
  new AuthError(409, "RESOURCE_LIMIT", "Resource limit reached");
export const invalid = () =>
  new AuthError(400, "INVALID_REQUEST", "Invalid request data");

export function page<T>(items: T[], input: PageInput) {
  return {
    items: items.slice(0, input.limit),
    page: {
      offset: input.offset,
      limit: input.limit,
      nextOffset:
        items.length > input.limit && input.offset + input.limit <= 10000
          ? input.offset + input.limit
          : null,
    },
  };
}

export const windowFor = (input: PageInput) => ({
  skip: input.offset,
  take: input.limit + 1,
});

export const accessible = (userId: string): Prisma.ReviewSessionWhereInput => ({
  OR: [{ ownerId: userId }, { members: { some: { userId, revokedAt: null } } }],
});

export function transaction<T>(
  db: PrismaClient,
  run: (tx: Prisma.TransactionClient) => Promise<T>,
  isolationLevel: Prisma.TransactionIsolationLevel = "ReadCommitted",
) {
  return databaseOperation(async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await db.$transaction(run, {
          isolationLevel,
          maxWait: 2000,
          timeout: 5000,
        });
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError))
          throw error;
        if (error.code === "P2002") throw conflict();
        if (error.code === "P2028")
          throw new AuthError(
            503,
            "SERVICE_UNAVAILABLE",
            "Service temporarily unavailable",
          );
        if (error.code !== "P2034") throw error;
        if (attempt === 2) throw conflict();
      }
    }
  });
}

export type Workspace = {
  tx: Prisma.TransactionClient;
  sessionId: string;
  userId: string;
  owner: boolean;
  role?: "REVIEWER" | "VIEWER";
  status: "ACTIVE" | "CLOSED" | "ARCHIVED";
};

export async function lockReviewSession(
  tx: Prisma.TransactionClient,
  sessionId: string,
  mode: "read" | "write" | "lifecycle",
) {
  // All workspace operations acquire this lock before reading membership.
  const lock = mode === "read" ? Prisma.sql`FOR SHARE` : Prisma.sql`FOR UPDATE`;
  const ids = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM "ReviewSession" WHERE id = ${sessionId}::uuid ${lock}`;
  if (!ids.length) throw forbidden();
}

export function workspace<T>(
  db: PrismaClient,
  sessionId: string,
  userId: string,
  permission: ReviewPermission,
  mode: "read" | "write" | "lifecycle",
  run: (scope: Workspace) => Promise<T>,
) {
  return transaction(db, async (tx) => {
    await lockReviewSession(tx, sessionId, mode);
    const session = await tx.reviewSession.findUniqueOrThrow({
      where: { id: sessionId },
      select: {
        ownerId: true,
        status: true,
        members: { where: { userId, revokedAt: null }, select: { role: true } },
      },
    });
    const owner = session.ownerId === userId;
    if (!permittedReview(owner, session.members[0]?.role, permission))
      throw forbidden();
    if (mode === "write" && session.status !== "ACTIVE") throw lifecycle();
    return run({
      tx,
      sessionId,
      userId,
      owner,
      role: session.members[0]?.role,
      status: session.status,
    });
  });
}
