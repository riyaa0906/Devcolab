import type { ReviewStatus } from "./core.js";

export type WorkspaceChange =
  | "session:updated"
  | "session:archived"
  | "session:restored"
  | "member:updated"
  | "member:revoked"
  | "file:created"
  | "file:updated"
  | "file:archived"
  | "comment:created"
  | "comment:updated"
  | "comment:deleted";

export interface WorkspaceEvent {
  id: string;
  kind: WorkspaceChange;
  sessionId: string;
  actorId: string;
  at: string;
  fileId?: string;
  revision?: number;
  commentId?: string;
  memberId?: string;
}

export interface Position {
  line: number;
  column: number;
}
export interface ActivityInput {
  fileId: string;
  revision: number;
  cursor: Position;
  selection?: { start: Position; end: Position };
  editing: boolean;
}
export type PresenceRole = "OWNER" | "REVIEWER" | "VIEWER";
export interface ParticipantPresence {
  userId: string;
  displayName: string;
  role: PresenceRole;
  activity?: ActivityInput & { at: number };
}

export type SocketFailure =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "INVALID_EVENT"
  | "RATE_LIMITED"
  | "UNAVAILABLE";
export type SocketAck = (
  result: { ok: true } | { ok: false; code: SocketFailure },
) => void;
export interface ClientEvents {
  "session:join": (input: { sessionId: string }, ack: SocketAck) => void;
  "session:leave": (ack: SocketAck) => void;
  "activity:update": (input: ActivityInput | null, ack?: SocketAck) => void;
}
export interface ReviewChanged {
  id: string;
  sessionId: string;
  reviewId: string;
  status: ReviewStatus;
}

export interface ServerEvents {
  "review:changed": (event: ReviewChanged) => void;
  "workspace:changed": (event: WorkspaceEvent) => void;
  "presence:snapshot": (input: {
    sessionId: string;
    participants: ParticipantPresence[];
  }) => void;
  "session:access-revoked": (input: { sessionId: string }) => void;
  "auth:required": () => void;
}
