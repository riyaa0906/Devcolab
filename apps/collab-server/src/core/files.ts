import { AuthError } from "../auth/errors.js";
import {
  capacity,
  lifecycle,
  missing,
  page,
  windowFor,
  type Workspace,
} from "./access.js";
import type { CoreSettings } from "./settings.js";
import type { PageInput } from "./validation.js";

const metadata = {
  id: true,
  path: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;
const revisionInfo = {
  version: true,
  path: true,
  language: true,
  createdAt: true,
} as const;
export const revisionContent = { ...revisionInfo, source: true } as const;
type FileInput = { path: string; language: string; source: string };

function sourceLimit(source: string, max: number) {
  if (Buffer.byteLength(source, "utf8") > max)
    throw new AuthError(
      413,
      "BODY_TOO_LARGE",
      "Source exceeds file byte limit",
    );
}

export async function getFile({ tx, sessionId }: Workspace, fileId: string) {
  const file = await tx.codeFile.findFirst({
    where: { id: fileId, sessionId },
    select: metadata,
  });
  if (!file) throw missing();
  return file;
}

export async function getRevision(
  scope: Workspace,
  fileId: string,
  version?: number,
) {
  await getFile(scope, fileId);
  const revision = await scope.tx.fileRevision.findFirst({
    where: { sessionId: scope.sessionId, fileId, version },
    select: revisionContent,
    orderBy: { version: "desc" },
  });
  if (!revision) throw missing();
  return revision;
}

export async function listFiles(
  { tx, sessionId }: Workspace,
  input: PageInput,
) {
  const rows = await tx.codeFile.findMany({
    where: { sessionId, archivedAt: null },
    select: {
      ...metadata,
      revisions: {
        take: 1,
        orderBy: { version: "desc" },
        select: revisionInfo,
      },
    },
    orderBy: [{ path: "asc" }, { id: "asc" }],
    ...windowFor(input),
  });
  return page(
    rows.map(({ revisions, ...file }) => ({
      ...file,
      currentRevision: revisions[0],
    })),
    input,
  );
}

export async function listRevisions(
  scope: Workspace,
  fileId: string,
  input: PageInput,
) {
  await getFile(scope, fileId);
  return page(
    await scope.tx.fileRevision.findMany({
      where: { sessionId: scope.sessionId, fileId },
      select: revisionInfo,
      orderBy: { version: "desc" },
      ...windowFor(input),
    }),
    input,
  );
}

export async function addFile(
  { tx, sessionId }: Workspace,
  input: FileInput,
  limits: CoreSettings,
) {
  sourceLimit(input.source, limits.bytes);
  if ((await tx.codeFile.count({ where: { sessionId } })) >= limits.files)
    throw capacity();
  const file = await tx.codeFile.create({
    data: {
      sessionId,
      path: input.path,
      revisions: { create: { ...input, version: 1 } },
    },
    select: { ...metadata, revisions: { select: revisionContent } },
  });
  const { revisions, ...details } = file;
  return { ...details, currentRevision: revisions[0] };
}

export async function changeFile(
  scope: Workspace,
  fileId: string,
  expected: number,
  input: Partial<FileInput> | null,
  limits: CoreSettings,
) {
  const file = await getFile(scope, fileId);
  if (file.archivedAt) throw lifecycle();
  const current = await getRevision(scope, fileId);
  if (current.version !== expected)
    throw new AuthError(
      409,
      "REVISION_CONFLICT",
      "File has changed since the expected revision",
    );
  if (!input) {
    await scope.tx.codeFile.update({
      where: { id: fileId },
      data: { archivedAt: new Date() },
      select: { id: true },
    });
    return;
  }
  const {
    path = current.path,
    language = current.language,
    source = current.source,
  } = input;
  sourceLimit(source, limits.bytes);
  if (
    path === current.path &&
    language === current.language &&
    source === current.source
  )
    return { ...file, currentRevision: current };
  if (current.version >= limits.revisions) throw capacity();
  const updated = await scope.tx.codeFile.update({
    where: { id: fileId },
    data: { path },
    select: metadata,
  });
  const currentRevision = await scope.tx.fileRevision.create({
    data: {
      sessionId: scope.sessionId,
      fileId,
      path,
      language,
      source,
      version: current.version + 1,
    },
    select: revisionContent,
  });
  return { ...updated, currentRevision };
}
