import { z } from "zod";
import { AuthError } from "./errors.js";

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const password = z
  .string()
  .refine(
    (value) =>
      Array.from(value).length >= 15 &&
      Buffer.byteLength(value, "utf8") <= 1024,
  );

export const loginInput = z.object({ email, password }).strict();
export const registerInput = loginInput
  .extend({ displayName: z.string().trim().min(1).max(80) })
  .strict();

export function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new AuthError(400, "INVALID_REQUEST", "Invalid request body");
  return result.data;
}
