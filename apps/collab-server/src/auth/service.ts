import type {
  LoginRequest,
  PublicUser,
  RegisterRequest,
} from "@devcolab/shared-types";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { AuthError, unauthorized } from "./errors.js";
import { hashPassword, verifyPassword } from "./passwords.js";
import {
  createSessionStore,
  databaseOperation,
  publicFields,
} from "./sessions.js";
import type { AuthSettings } from "./settings.js";
import { createTokens } from "./tokens.js";

export function createAuthService(
  db: PrismaClient,
  settings: AuthSettings,
  key: Uint8Array,
) {
  const sessions = createSessionStore(db, settings.refreshSeconds);
  const tokens = createTokens(settings, key);

  async function credentials(
    user: PublicUser,
    session: { id: string; refreshToken: string; expiresAt: Date },
  ) {
    return {
      user,
      ...session,
      accessToken: await tokens.sign(user.id, session.id, session.expiresAt),
    };
  }

  return {
    async register(input: RegisterRequest) {
      const { password, ...profile } = input;
      const passwordHash = await hashPassword(password);
      try {
        return await databaseOperation(() =>
          db.user.create({
            data: { ...profile, passwordHash },
            select: publicFields,
          }),
        );
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        ) {
          throw new AuthError(
            409,
            "EMAIL_IN_USE",
            "Registration could not be completed",
          );
        }
        throw error;
      }
    },
    async login(input: LoginRequest) {
      const record = await databaseOperation(() =>
        db.user.findUnique({
          where: { email: input.email },
          select: { ...publicFields, passwordHash: true },
        }),
      );
      if (
        !(await verifyPassword(input.password, record?.passwordHash)) ||
        !record
      )
        throw unauthorized();
      const { id, email, displayName } = record;
      return credentials({ id, email, displayName }, await sessions.open(id));
    },
    async authenticate(accessToken?: string) {
      if (!accessToken) return null;
      const identity = await tokens.verify(accessToken);
      if (!identity) return null;
      const user = await sessions.profile(identity);
      return user ? { ...identity, user } : null;
    },
    async refresh(refreshToken?: string) {
      const session = await sessions.rotate(refreshToken);
      if (!session) throw unauthorized();
      return credentials(session.user, session);
    },
    async logout(accessToken?: string, refreshToken?: string) {
      const identity = accessToken ? await tokens.verify(accessToken) : null;
      return sessions.revoke(identity, refreshToken);
    },
    revokeAll: sessions.revokeAll,
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
