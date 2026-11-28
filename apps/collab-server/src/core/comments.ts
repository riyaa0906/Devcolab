import { forbidden } from "../auth/errors.js";
import {
  capacity,
  invalid,
  lifecycle,
  missing,
  page,
  windowFor,
  type Workspace,
} from "./access.js";
import { getFile, getRevision } from "./files.js";
import { validLines, type PageInput } from "./validation.js";

const fields = {
  id: true,
  fileId: true,
  version: true,
  authorId: true,
  startLine: true,
  endLine: true,
  content: true,
  resolved: true,
  createdAt: true,
  updatedAt: true,
  author: { select: { user: { select: { displayName: true } } } },
} as const;

export async function listComments(
  scope: Workspace,
  fileId: string,
  input: PageInput & { version?: number; resolved?: boolean },
) {
  await getFile(scope, fileId);
  if (input.version !== undefined)
    await getRevision(scope, fileId, input.version);
  return page(
    await scope.tx.comment.findMany({
      where: {
        sessionId: scope.sessionId,
        fileId,
        deletedAt: null,
        version: input.version,
        resolved: input.resolved,
      },
      select: fields,
      orderBy: [
        { version: "desc" },
        { startLine: "asc" },
        { createdAt: "asc" },
        { id: "asc" },
      ],
      ...windowFor(input),
    }),
    input,
  );
}

export async function addComment(
  scope: Workspace,
  fileId: string,
  input: {
    version: number;
    startLine: number;
    endLine?: number;
    content: string;
  },
  max: number,
) {
  if ((await getFile(scope, fileId)).archivedAt) throw lifecycle();
  const revision = await getRevision(scope, fileId, input.version);
  const endLine = input.endLine ?? input.startLine;
  if (!validLines(revision.source, input.startLine, endLine)) throw invalid();
  if (
    (await scope.tx.comment.count({
      where: { sessionId: scope.sessionId, fileId },
    })) >= max
  )
    throw capacity();
  return scope.tx.comment.create({
    data: {
      ...input,
      endLine,
      fileId,
      sessionId: scope.sessionId,
      authorId: scope.userId,
    },
    select: fields,
  });
}

export async function changeComment(
  scope: Workspace,
  fileId: string,
  commentId: string,
  input: { content?: string; resolved?: boolean } | null,
) {
  if ((await getFile(scope, fileId)).archivedAt) throw lifecycle();
  const comment = await scope.tx.comment.findFirst({
    where: {
      sessionId: scope.sessionId,
      fileId,
      id: commentId,
      deletedAt: null,
    },
    select: { authorId: true },
  });
  if (!comment) throw missing();
  const author = comment.authorId === scope.userId;
  if ((!author && !scope.owner) || (!author && input?.content !== undefined))
    throw forbidden();
  return scope.tx.comment.update({
    where: { id: commentId },
    data: input ?? { deletedAt: new Date() },
    select: fields,
  });
}
