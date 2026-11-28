import { expect, it } from "vitest";
import { eventLedger, participantColor } from "../lib/realtime";
import { draft, reconcileCommitted, reconcileDraft } from "../lib/workspace";

const file = {
  id: "file",
  path: "a.ts",
  createdAt: "",
  updatedAt: "",
  archivedAt: null,
  currentRevision: {
    version: 2,
    path: "a.ts",
    language: "typescript",
    createdAt: "",
    source: "persisted",
  },
};
const latest = {
  ...file,
  path: "b.ts",
  currentRevision: {
    ...file.currentRevision,
    version: 3,
    path: "b.ts",
    source: "new persisted",
  },
};

it("deduplicates events within a bounded ledger", () => {
  const accept = eventLedger(2);
  expect([
    accept("first"),
    accept("first"),
    accept("second"),
    accept("third"),
    accept("first"),
  ]).toEqual([true, false, true, true, true]);
});
it("adopts authoritative revisions for clean documents and ignores delayed older reads", () => {
  const changed = reconcileCommitted(draft(file), latest);
  expect(changed.source).toBe("new persisted");
  expect(changed.path).toBe("b.ts");
  expect(reconcileCommitted(changed, file)).toBe(changed);
});
it("preserves dirty drafts and marks remote archival without losing source", () => {
  const dirty = { ...draft(file), source: "unsaved" };
  expect(reconcileCommitted(dirty, latest)).toBe(dirty);
  const archived = reconcileCommitted(dirty, { ...latest, archivedAt: "now" });
  expect(archived.source).toBe("unsaved");
  expect(archived.file.archivedAt).toBe("now");
  const reconciled = reconcileDraft(dirty, latest);
  expect(reconciled.source).toBe("unsaved");
  expect(reconciled.file.currentRevision.version).toBe(3);
});
it("assigns stable colours from server-derived identity", () => {
  expect(participantColor("reviewer")).toBe(participantColor("reviewer"));
  expect(participantColor("viewer")).toBeLessThan(6);
});
