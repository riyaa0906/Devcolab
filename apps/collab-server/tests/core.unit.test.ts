import { expect, it } from "vitest";
import {
  filePath,
  createFile,
  paged,
  validLines,
} from "../src/core/validation.js";
import { readCoreSettings } from "../src/core/settings.js";

it("accepts portable relative paths and rejects traversal, reserved names and unsafe separators", () => {
  expect(filePath.safeParse("src/hello.test.ts").success).toBe(true);
  for (const path of [
    "/tmp/a",
    "../a",
    "a/./b",
    "a//b",
    "a\\b",
    "a\0b",
    "C:/tmp",
    "prn.txt",
    "file.",
  ]) {
    expect(filePath.safeParse(path).success).toBe(false);
  }
});
it("canonicalizes source newlines and uses the database convention for trailing lines", () => {
  const { source } = createFile.parse({
    path: "a.ts",
    language: "typescript",
    source: "first\r\nsecond\r",
  });
  expect(source).toBe("first\nsecond\n");
  expect(validLines(source, 2, 3)).toBe(true);
  expect(validLines(source, 3, 4)).toBe(false);
  expect(validLines(source, 2, 1)).toBe(false);
});
it("validates pagination and bounded resource configuration", () => {
  expect(paged.parse({})).toEqual({ offset: 0, limit: 25 });
  expect(paged.safeParse({ limit: "101" }).success).toBe(false);
  expect(paged.safeParse({ offset: "10001" }).success).toBe(false);
  expect(() => readCoreSettings({ CORE_MAX_FILES: "0" })).toThrow();
});

it("rejects unsafe worker origins and header whitespace", async () => {
  const { reviewSettings, workerConnection } =
    await import("../src/reviews/settings.js");
  const settings = reviewSettings({});
  const env = {
    AI_REVIEW_WORKER_ENABLED: "true",
    AI_INTERNAL_SECRET: "x".repeat(32),
  };
  expect(workerConnection(env, settings).url.origin).toBe(
    "http://127.0.0.1:8000",
  );
  for (const value of [
    "http://example.invalid",
    "https://user@example.invalid",
    "https://example.invalid/path",
    "https://example.invalid/?key=value",
  ]) {
    expect(() =>
      workerConnection({ ...env, AI_SERVICE_URL: value }, settings),
    ).toThrow("Invalid AI_SERVICE_URL");
  }
  expect(() =>
    workerConnection(
      { ...env, AI_INTERNAL_SECRET: env.AI_INTERNAL_SECRET + "\n" },
      settings,
    ),
  ).toThrow("Invalid AI_INTERNAL_SECRET");
});
