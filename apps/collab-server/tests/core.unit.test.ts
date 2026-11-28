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
