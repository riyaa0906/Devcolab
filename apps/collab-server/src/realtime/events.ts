import { randomUUID } from "node:crypto";
import type { WorkspaceChange, WorkspaceEvent } from "@devcolab/shared-types";
import type { Request } from "express";

export interface Notifications {
  workspace(event: WorkspaceEvent): void;
  authentication(target: { sessionIds: string[] }): void;
}

const mutations: Record<string, WorkspaceChange> = {
  "PATCH /sessions/:sessionId": "session:updated",
  "POST /sessions/:sessionId/archive": "session:archived",
  "POST /sessions/:sessionId/restore": "session:restored",
  "POST /sessions/:sessionId/members": "member:updated",
  "PATCH /sessions/:sessionId/members/:userId": "member:updated",
  "DELETE /sessions/:sessionId/members/:userId": "member:revoked",
  "POST /sessions/:sessionId/files": "file:created",
  "PATCH /sessions/:sessionId/files/:fileId": "file:updated",
  "DELETE /sessions/:sessionId/files/:fileId": "file:archived",
  "POST /sessions/:sessionId/files/:fileId/comments": "comment:created",
  "PATCH /sessions/:sessionId/files/:fileId/comments/:commentId":
    "comment:updated",
  "DELETE /sessions/:sessionId/files/:fileId/comments/:commentId":
    "comment:deleted",
};

export function committedEvent(
  req: Request,
  sessionId: string,
  actorId: string,
  value: unknown,
): WorkspaceEvent | undefined {
  const kind = mutations[`${req.method} ${req.route.path}`];
  if (!kind) return;
  const data = value && typeof value === "object" ? value : {};
  const id = "id" in data && typeof data.id === "string" ? data.id : undefined;
  const version =
    "version" in data && typeof data.version === "number"
      ? data.version
      : undefined;
  const current = "currentRevision" in data ? data.currentRevision : undefined;
  const revision =
    current &&
    typeof current === "object" &&
    "version" in current &&
    typeof current.version === "number"
      ? current.version
      : version;
  return {
    id: randomUUID(),
    kind,
    sessionId,
    actorId,
    at: new Date().toISOString(),
    fileId:
      typeof req.params.fileId === "string"
        ? req.params.fileId
        : kind === "file:created"
          ? id
          : undefined,
    revision,
    commentId:
      typeof req.params.commentId === "string"
        ? req.params.commentId
        : kind === "comment:created"
          ? id
          : undefined,
    memberId:
      typeof req.params.userId === "string"
        ? req.params.userId
        : "userId" in data && typeof data.userId === "string"
          ? data.userId
          : undefined,
  };
}

export function notify(publish: () => void) {
  try {
    publish();
  } catch {
    console.error("Realtime notification unavailable");
  }
}
