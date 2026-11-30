import type {
  AIReviewOptions,
  AIReviewSubmission,
} from "@devcolab/shared-types";
import { expect, it } from "vitest";
import {
  inProgress,
  reviewKey,
  reviewMessage,
  selectionFits,
} from "../lib/ai-review";

const options: AIReviewOptions = {
  maxFiles: 8,
  maxBytes: 512,
  maxFileBytes: 24000,
  maxTokens: 7600,
  maxAgents: 4,
  outputTokens: 768,
  files: [
    { fileId: "a", path: "a.py", version: 2, sourceBytes: 38, pathBytes: 4 },
    { fileId: "b", path: "b.ts", version: 1, sourceBytes: 38, pathBytes: 4 },
  ],
};

it("uses the estimated context budget as well as count and byte limits", () => {
  expect(selectionFits(options, options.files, 4)).toBe(true);
  expect(selectionFits({ ...options, maxTokens: 7000 }, options.files, 4)).toBe(
    false,
  );
  expect(selectionFits(options, [], 4)).toBe(false);
  expect(selectionFits(options, options.files, 0)).toBe(false);
});

it("reuses the request key across selection reordering and changes it for a new revision", () => {
  const pending = new Map<string, string>();
  let count = 0;
  const uuid = () => String(++count);
  const input: AIReviewSubmission = {
    files: [
      { fileId: "a", expectedRevision: 2 },
      { fileId: "b", expectedRevision: 1 },
    ],
    agents: ["BUG_DETECTION", "CODE_QUALITY"],
  };
  const first = reviewKey(input, pending, uuid);
  expect(
    reviewKey(
      {
        ...input,
        files: [...input.files].reverse(),
        agents: ["CODE_QUALITY", "BUG_DETECTION"],
      },
      pending,
      uuid,
    ),
  ).toEqual(first);
  expect(
    reviewKey(
      {
        ...input,
        files: [{ fileId: "a", expectedRevision: 3 }, input.files[1]],
      },
      pending,
      uuid,
    ).key,
  ).not.toBe(first.key);
});

it("distinguishes deferral and partial and timed out outcomes", () => {
  expect(inProgress("QUEUED")).toBe(true);
  expect(inProgress("PARTIAL")).toBe(false);
  expect(reviewMessage("QUEUED", "BUDGET_DEFERRED")).toContain(
    "provider budget",
  );
  expect(reviewMessage("PARTIAL")).toContain("Available findings");
  expect(reviewMessage("FAILED", null, "REVIEW_DEADLINE")).toContain(
    "timed out",
  );
});
