import type { RequestHandler } from "express";
import { z } from "zod";
import type { PrismaClient } from "../generated/prisma/client.js";
import { forbidden, unauthorized } from "./errors.js";
import { databaseOperation } from "./sessions.js";

export type ReviewPermission = "read" | "contribute" | "manage";

export function permittedReview(
  owner: boolean,
  role: "REVIEWER" | "VIEWER" | undefined,
  permission: ReviewPermission,
) {
  return (
    owner ||
    (permission === "read" && role !== undefined) ||
    (permission === "contribute" && role === "REVIEWER")
  );
}

export function requireReviewPermission(
  db: PrismaClient,
  permission: ReviewPermission,
): RequestHandler {
  return async (request, _response, next) => {
    if (!request.auth) throw unauthorized();
    const id = z.uuid().safeParse(request.params.sessionId);
    if (!id.success) throw forbidden();
    const { userId } = request.auth;
    const session = await databaseOperation(() =>
      db.reviewSession.findUnique({
        where: { id: id.data },
        select: {
          ownerId: true,
          members: {
            where: { userId, revokedAt: null },
            select: { role: true },
          },
        },
      }),
    );
    if (!session) throw forbidden();
    const role = session.members[0]?.role;
    if (!permittedReview(session.ownerId === userId, role, permission))
      throw forbidden();
    next();
  };
}
