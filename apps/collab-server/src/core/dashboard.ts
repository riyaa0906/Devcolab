import type { PrismaClient } from "../generated/prisma/client.js";
import { accessible, transaction } from "./access.js";
import { reviewFields } from "./history.js";
import { sessionFields } from "./sessions.js";

export function dashboard(db: PrismaClient, userId: string) {
  return transaction(
    db,
    async (tx) => {
      const access = accessible(userId);
      const inSession = { session: access };
      const [
        groups,
        owned,
        files,
        reviews,
        openComments,
        recentSessions,
        recentReviews,
      ] = await Promise.all([
        tx.reviewSession.groupBy({
          by: ["status"],
          where: access,
          _count: { _all: true },
        }),
        tx.reviewSession.count({ where: { ownerId: userId } }),
        tx.codeFile.count({ where: { ...inSession, archivedAt: null } }),
        tx.aIReview.count({ where: { requester: inSession } }),
        tx.comment.count({
          where: {
            deletedAt: null,
            resolved: false,
            revision: { file: { ...inSession, archivedAt: null } },
          },
        }),
        tx.reviewSession.findMany({
          where: access,
          select: sessionFields,
          orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
          take: 10,
        }),
        tx.aIReview.findMany({
          where: { requester: inSession },
          select: reviewFields,
          orderBy: [{ createdAt: "desc" }, { id: "asc" }],
          take: 10,
        }),
      ]);
      const total = groups.reduce((sum, row) => sum + row._count._all, 0);
      const status = (value: string) =>
        groups.find((row) => row.status === value)?._count._all ?? 0;
      return {
        owned,
        shared: total - owned,
        active: status("ACTIVE"),
        archived: status("ARCHIVED"),
        closed: status("CLOSED"),
        files,
        reviews,
        openComments,
        recentSessions,
        recentReviews,
      };
    },
    "RepeatableRead",
  );
}
