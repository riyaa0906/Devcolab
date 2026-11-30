"use client";

import type {
  ActivityInput,
  ClientEvents,
  ParticipantPresence,
  ReviewChanged,
  ServerEvents,
  WorkspaceEvent,
} from "@devcolab/shared-types";
import { useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { apiOrigin, ApiError } from "./api";
import { useAuth } from "./auth";

export type ConnectionState =
  | "Connecting"
  | "Connected"
  | "Reconnecting"
  | "Disconnected"
  | "Authentication required";

export function eventLedger(limit = 256) {
  const seen = new Set<string>();
  return (id: string) => {
    if (seen.has(id)) return false;
    seen.add(id);
    if (seen.size > limit) {
      const first = seen.values().next().value;
      if (first) seen.delete(first);
    }
    return true;
  };
}
export function participantColor(id: string) {
  return [...id].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 6, 0);
}

type Handlers = {
  reconcile(event?: WorkspaceEvent): void;
  review?(event: ReviewChanged): void;
  revoke(): void;
};

export function useRealtime(sessionId: string, handlers: Handlers) {
  const auth = useAuth();
  const [connection, setConnection] = useState<ConnectionState>("Connecting");
  const [participants, setParticipants] = useState<ParticipantPresence[]>([]);
  const [enabled, setEnabled] = useState(true);
  const socketRef = useRef<Socket<ServerEvents, ClientEvents> | null>(null);
  const latest = useRef({ handlers, api: auth.api });
  useEffect(() => {
    latest.current = { handlers, api: auth.api };
  }, [handlers, auth.api]);

  useEffect(() => {
    if (!auth.user?.id || !enabled) return;
    let active = true,
      joined = false,
      revoked = false,
      renewing = false,
      attempts = 0;
    const seen = eventLedger();
    const socket: Socket<ServerEvents, ClientEvents> = io(apiOrigin(), {
      transports: ["websocket"],
      withCredentials: true,
      autoConnect: false,
      timeout: 4000,
      reconnection: true,
      reconnectionAttempts: 5,
      reconnectionDelay: 750,
      reconnectionDelayMax: 4000,
    });
    socketRef.current = socket;
    let retry: ReturnType<typeof setTimeout> | undefined;
    function schedule() {
      if (!active || revoked || retry || attempts >= 5) return;
      attempts++;
      retry = setTimeout(
        () => {
          retry = undefined;
          if (active && !revoked) socket.connect();
        },
        Math.min(attempts * 750, 4000),
      );
    }
    async function authenticate() {
      if (renewing || !active || revoked) return;
      renewing = true;
      setConnection("Authentication required");
      try {
        await latest.current.api("/auth/me");
        if (active) schedule();
      } catch (error) {
        if (active && !(error instanceof ApiError && error.status === 401)) {
          setConnection("Disconnected");
          schedule();
        }
      } finally {
        renewing = false;
      }
    }
    function revoke() {
      revoked = true;
      joined = false;
      socket.disconnect();
      setParticipants([]);
      setConnection("Disconnected");
      latest.current.handlers.revoke();
    }
    socket.on("connect", () => {
      setConnection("Connecting");
      socket
        .timeout(4000)
        .emit("session:join", { sessionId }, (error, result) => {
          if (!active) return;
          if (error || !result.ok) {
            if (!error && !result.ok && result.code === "FORBIDDEN") {
              revoke();
              return;
            }
            socket.disconnect();
            schedule();
            return;
          }
          joined = true;
          attempts = 0;
          setConnection("Connected");
          latest.current.handlers.reconcile();
        });
    });
    socket.on("connect_error", (error) => {
      if (error.message === "UNAUTHORIZED") {
        void authenticate();
        return;
      }
      setConnection(socket.active ? "Reconnecting" : "Disconnected");
      if (!socket.active) schedule();
    });
    socket.on("disconnect", (reason) => {
      joined = false;
      setParticipants([]);
      if (!active || revoked || renewing) return;
      setConnection(socket.active ? "Reconnecting" : "Disconnected");
      if (reason === "io server disconnect") schedule();
    });
    socket.io.on("reconnect_attempt", () => {
      if (active) setConnection("Reconnecting");
    });
    socket.io.on("reconnect_failed", () => {
      if (active) setConnection("Disconnected");
    });
    socket.on("auth:required", () => void authenticate());
    socket.on("session:access-revoked", (event) => {
      if (event.sessionId === sessionId) revoke();
    });
    socket.on("presence:snapshot", (event) => {
      if (event.sessionId === sessionId && !revoked)
        setParticipants(event.participants);
    });
    socket.on("workspace:changed", (event) => {
      if (joined && event.sessionId === sessionId && seen(event.id))
        latest.current.handlers.reconcile(event);
    });
    socket.on("review:changed", (event) => {
      if (joined && !revoked && event.sessionId === sessionId && seen(event.id))
        latest.current.handlers.review?.(event);
    });
    // Pub/Sub is best effort. A quiet visible tab periodically refreshes authoritative state.
    const fallback = setInterval(() => {
      if (active && !revoked && document.visibilityState === "visible")
        latest.current.handlers.reconcile();
    }, 30000);
    socket.connect();
    return () => {
      active = false;
      if (retry) clearTimeout(retry);
      clearInterval(fallback);
      socket.removeAllListeners();
      socket.io.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
    };
  }, [auth.user?.id, sessionId, enabled]);

  function publish(activity: ActivityInput | null) {
    const socket = socketRef.current;
    if (socket?.connected) {
      if (activity) socket.volatile.emit("activity:update", activity);
      else socket.emit("activity:update", null);
    }
  }
  function toggle() {
    if (!enabled) {
      setConnection("Connecting");
      setEnabled(true);
    } else {
      setEnabled(false);
      setParticipants([]);
      setConnection("Disconnected");
    }
  }
  return { connection, participants, enabled, toggle, publish };
}
