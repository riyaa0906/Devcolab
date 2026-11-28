import { forbidden } from "../auth/errors.js";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import {
  accessible,
  capacity,
  conflict,
  lifecycle,
  missing,
  page,
  transaction,
  windowFor,
  type Workspace,
} from "./access.js";
import type { PageInput } from "./validation.js";

export const sessionFields = {
  id: true,
  title: true,
  description: true,
  ownerId: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;
const memberFields = {
  userId: true,
  role: true,
  joinedAt: true,
  user: { select: { displayName: true } },
} as const;

export function sessions(db: PrismaClient, maxOwned: number) {
  return {
    create(
      userId: string,
      data: { title: string; description?: string | null },
    ) {
      return transaction(db, async (tx) => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId}::uuid FOR UPDATE`;
        if (
          (await tx.reviewSession.count({ where: { ownerId: userId } })) >=
          maxOwned
        )
          throw capacity();
        return tx.reviewSession.create({
          data: {
            ...data,
            ownerId: userId,
            members: { create: { userId, role: "REVIEWER" } },
          },
          select: sessionFields,
        });
      });
    },
    list(
      userId: string,
      input: PageInput & {
        search?: string;
        status?: "ACTIVE" | "ARCHIVED" | "CLOSED";
        sort: "recent" | "oldest" | "title";
      },
    ) {
      return transaction(db, async (tx) => {
        const sort: Prisma.ReviewSessionOrderByWithRelationInput =
          input.sort === "title"
            ? { title: "asc" }
            : { updatedAt: input.sort === "recent" ? "desc" : "asc" };
        const search = input.search?.replace(/[\\%_]/g, "\\$&");
        const rows = await tx.reviewSession.findMany({
          where: {
            AND: [
              accessible(userId),
              {
                status: input.status,
                title: search
                  ? { contains: search, mode: "insensitive" }
                  : undefined,
              },
            ],
          },
          select: sessionFields,
          orderBy: [sort, { id: "asc" }],
          ...windowFor(input),
        });
        return page(rows, input);
      });
    },
  };
}

export function sessionDetail({ tx, sessionId }: Workspace) {
  return tx.reviewSession.findUniqueOrThrow({
    where: { id: sessionId },
    select: sessionFields,
  });
}

export function updateSession(
  { tx, sessionId }: Workspace,
  data: { title?: string; description?: string | null },
) {
  return tx.reviewSession.update({
    where: { id: sessionId },
    data,
    select: sessionFields,
  });
}

export function setArchived(scope: Workspace, archived: boolean) {
  if ((scope.status === "ARCHIVED") === archived) throw lifecycle();
  return scope.tx.reviewSession.update({
    where: { id: scope.sessionId },
    data: { status: archived ? "ARCHIVED" : "ACTIVE" },
    select: sessionFields,
  });
}

export async function listMembers(
  { tx, sessionId }: Workspace,
  input: PageInput,
) {
  return page(
    await tx.sessionMember.findMany({
      where: { sessionId, revokedAt: null },
      select: memberFields,
      orderBy: [{ joinedAt: "asc" }, { userId: "asc" }],
      ...windowFor(input),
    }),
    input,
  );
}

export async function addParticipant(
  { tx, sessionId, userId }: Workspace,
  email: string,
  role: "REVIEWER" | "VIEWER",
  max: number,
) {
  const user = await tx.user.findFirst({
    where: { email, passwordHash: { startsWith: "$argon2id$" } },
    select: { id: true },
  });
  if (!user) throw missing();
  if (user.id === userId) throw forbidden();
  const key = { sessionId, userId: user.id };
  const membership = await tx.sessionMember.findUnique({
    where: { sessionId_userId: key },
    select: { revokedAt: true },
  });
  if (membership?.revokedAt === null) throw conflict();
  if (
    (await tx.sessionMember.count({ where: { sessionId, revokedAt: null } })) >=
    max
  )
    throw capacity();
  if (membership)
    return tx.sessionMember.update({
      where: { sessionId_userId: key },
      data: { role, revokedAt: null, joinedAt: new Date() },
      select: memberFields,
    });
  return tx.sessionMember.create({
    data: { ...key, role },
    select: memberFields,
  });
}

export async function changeParticipant(
  scope: Workspace,
  target: string,
  role?: "REVIEWER" | "VIEWER",
) {
  if (target === scope.userId) throw forbidden();
  const key = { sessionId: scope.sessionId, userId: target };
  const active = await scope.tx.sessionMember.findFirst({
    where: { ...key, revokedAt: null },
    select: { userId: true },
  });
  if (!active) throw missing();
  return scope.tx.sessionMember.update({
    where: { sessionId_userId: key },
    data: role ? { role } : { revokedAt: new Date() },
    select: memberFields,
  });
}
