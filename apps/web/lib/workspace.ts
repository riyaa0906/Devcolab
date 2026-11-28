import type { CodeFileMetadata, Revision } from "@devcolab/shared-types";

export type FileData = CodeFileMetadata<Revision>;
export type Draft = {
  file: FileData;
  source: string;
  path: string;
  language: string;
};
export const languages = [
  "plaintext",
  "typescript",
  "javascript",
  "jsx",
  "tsx",
  "python",
  "json",
  "markdown",
  "html",
  "css",
  "sql",
  "bash",
  "yaml",
  "go",
  "rust",
  "java",
  "c",
  "cpp",
  "csharp",
  "ruby",
  "php",
  "xml",
  "toml",
];
export function draft(file: FileData): Draft {
  return {
    file,
    source: file.currentRevision.source,
    path: file.path,
    language: file.currentRevision.language,
  };
}
export function isDirty(item: Draft) {
  return (
    item.source !== item.file.currentRevision.source ||
    item.path !== item.file.path ||
    item.language !== item.file.currentRevision.language
  );
}
export function saveBody(item: Draft) {
  return {
    expectedRevision: item.file.currentRevision.version,
    source: item.source,
    path: item.path,
    language: item.language,
  };
}
export function finishSave(
  submitted: Draft,
  current: Draft,
  updated: FileData,
) {
  return {
    ...draft(updated),
    source:
      current.source === submitted.source
        ? updated.currentRevision.source
        : current.source,
    path: current.path === submitted.path ? updated.path : current.path,
    language:
      current.language === submitted.language
        ? updated.currentRevision.language
        : current.language,
  };
}
export function canContribute(status: string, owner: boolean, role?: string) {
  return status === "ACTIVE" && (owner || role === "REVIEWER");
}
export function canComment(
  dirty: boolean,
  historical: boolean,
  contributor: boolean,
) {
  return contributor && !dirty && !historical;
}

export function reconcileDraft(local: Draft, latest: FileData): Draft {
  return {
    file: latest,
    path: local.path === local.file.path ? latest.path : local.path,
    source:
      local.source === local.file.currentRevision.source
        ? latest.currentRevision.source
        : local.source,
    language:
      local.language === local.file.currentRevision.language
        ? latest.currentRevision.language
        : local.language,
  };
}

export function reconcileCommitted(local: Draft, latest: FileData): Draft {
  if (
    latest.currentRevision.version < local.file.currentRevision.version ||
    (local.file.archivedAt && !latest.archivedAt)
  )
    return local;
  if (isDirty(local)) {
    return latest.archivedAt
      ? { ...local, file: { ...local.file, archivedAt: latest.archivedAt } }
      : local;
  }
  return draft(latest);
}
