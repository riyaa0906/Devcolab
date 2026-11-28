import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { unavailable } from "./errors.js";
import { newRefreshToken, parseRefreshToken, refreshHash } from "./tokens.js";

export const publicFields = {
  id: true,
  email: true,
  displayName: true,
} as const;

export type Identity = { userId: string; sessionId: string };

export async function databaseOperation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientInitializationError ||
      (error instanceof Prisma.PrismaClientKnownRequestError &&
        [
          "P1000",
          "P1001",
          "P1002",
          "P1008",
          "P1017",
          "P2024",
          "P2037",
        ].includes(error.code))
    ) {
      throw unavailable();
    }
    throw error;
  }
}

export function createSessionStore(db: PrismaClient, refreshSeconds: number) {
  return {
    async open(userId: string) {
      const id = randomUUID();
      const refreshToken = newRefreshToken(id);
      const expiresAt = new Date(Date.now() + refreshSeconds * 1000);
      await databaseOperation(() =>
        db.authSession.create({
          data: {
            id,
            userId,
            refreshHash: refreshHash(refreshToken),
            expiresAt,
          },
          select: { id: true },
        }),
      );
      return { id, refreshToken, expiresAt };
    },
    async profile(identity: Identity) {
      const session = await databaseOperation(() =>
        db.authSession.findFirst({
          where: {
            id: identity.sessionId,
            userId: identity.userId,
            revokedAt: null,
            expiresAt: { gt: new Date() },
          },
          select: { user: { select: publicFields } },
        }),
      );
      return session?.user ?? null;
    },
    async rotate(token?: string) {
      const credential = parseRefreshToken(token);
      if (!credential) return null;
      const { sessionId: id, refreshHash: previous } = credential;
      const now = new Date();
      const refreshToken = newRefreshToken(id);
      const [session] = await databaseOperation(() =>
        db.authSession.updateManyAndReturn({
          where: {
            id,
            refreshHash: previous,
            revokedAt: null,
            expiresAt: { gt: now },
          },
          data: { refreshHash: refreshHash(refreshToken), rotatedAt: now },
          select: { id: true, expiresAt: true, user: { select: publicFields } },
        }),
      );
      return session ? { ...session, refreshToken } : null;
    },
    async revoke(identity: Identity | null, token?: string) {
      const now = new Date();
      let where: Prisma.AuthSessionWhereInput;
      if (identity) {
        where = {
          id: identity.sessionId,
          userId: identity.userId,
          revokedAt: null,
        };
      } else {
        const credential = parseRefreshToken(token);
        if (!credential) return [];
        where = {
          id: credential.sessionId,
          refreshHash: credential.refreshHash,
          revokedAt: null,
          expiresAt: { gt: now },
        };
      }
      return databaseOperation(() =>
        db.authSession.updateManyAndReturn({
          where,
          data: { revokedAt: now },
          select: { id: true },
        }),
      );
    },
    async revokeAll(userId: string) {
      return databaseOperation(() =>
        db.authSession.updateManyAndReturn({
          where: { userId, revokedAt: null },
          data: { revokedAt: new Date() },
          select: { id: true },
        }),
      );
    },
  };
}
