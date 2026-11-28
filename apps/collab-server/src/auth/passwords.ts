import { Algorithm, hash, verify } from "@node-rs/argon2";
import { randomBytes } from "node:crypto";

const parameters = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19 * 1024,
  timeCost: 2,
  parallelism: 1,
};

export function hashPassword(password: string) {
  return hash(password, parameters);
}

let dummy: Promise<string> | undefined;

export async function verifyPassword(
  password: string,
  stored?: string,
): Promise<boolean> {
  const enabled = stored?.startsWith("$argon2id$") === true;
  const target = enabled
    ? stored
    : await (dummy ??= hashPassword(randomBytes(32).toString("hex")));
  if (!target) return false;
  const matches = await verify(target, password);
  return enabled && matches;
}
