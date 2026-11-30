# Real-time collaboration

The collaboration HTTP server serves Socket.IO on its existing port 4000 and the default `/socket.io` path. The browser uses WebSocket with the existing credentialed cookie session. The server also checks the exact configured frontend Origin for Engine.IO requests and rejects missing or untrusted origins. Local browser use requires `127.0.0.1` for both DevColab hosts. HTTPS deployments must use the existing Secure cookie settings.

## Authentication and rooms

The handshake uses the existing access JWT verifier and checks the PostgreSQL authentication session. The server disconnects at the JWT expiry timestamp and revalidates the authentication session at most every five seconds by default. REST logout and logout-all also publish the revoked session IDs to all backend instances. These IDs stay server-side. On expiry, the frontend uses the established HTTP refresh flow, then obtains a new socket with the renewed cookie.

The client can request one review UUID. The server derives its room name and checks owner or active membership under a PostgreSQL shared session-row lock. This is the same row that membership mutations lock exclusively. On protected delivery, the receiving server rechecks the membership and authentication sessions under shared locks before enqueueing the payload. A revoked member is removed from the room and notified privately. Sources already delivered to a browser cannot be recalled. Viewers can publish cursor activity. Only contributors in active sessions can publish editing activity.

## Event contracts

Acknowledgements use `{ok:true}` or `{ok:false,code}`. Codes include `UNAUTHORIZED`, `FORBIDDEN`, `INVALID_EVENT`, `RATE_LIMITED`, and `UNAVAILABLE`. Frontend joins time out after four seconds.

| Direction        | Event                    | Payload                                                                                                              |
| ---------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Client to server | `session:join`           | Session UUID and acknowledgement                                                                                     |
| Client to server | `session:leave`          | Acknowledgement                                                                                                      |
| Client to server | `activity:update`        | File UUID, persisted revision, one-based cursor, optional ordered selection, and editing flag. Null clears activity. |
| Server to client | `presence:snapshot`      | Session UUID and authorized participant identities, roles, and fresh activity                                        |
| Server to client | `workspace:changed`      | Event ID, kind, session and actor UUIDs, ISO timestamp, and optional resource IDs and revision                       |
| Server to client | `session:access-revoked` | Session UUID                                                                                                         |
| Server to client | `auth:required`          | No data                                                                                                              |

Workspace kinds cover session update, archive and restore, member update and revocation, file creation, update and archival, and comment creation, update and deletion. Comment resolution uses the update event. The client may send neither workspace events nor identity claims. Full source and comment text are fetched using authorized REST endpoints.

## Presence and synchronization

Each presence snapshot aggregates active Socket.IO sockets across the Redis adapter and deduplicates by user. A user remains online while any authorized tab remains connected. Engine.IO ping and timeout detect crashed connections. A Redis lease limits concurrent connections per account and expires if heartbeats cease. Activity expires after 12 seconds and only decorates the matching file and persisted revision. Editors suppress cursor decorations while displaying incompatible unsaved source. Cursor labels are rendered using DOM text.

REST stays authoritative for persistent writes. The router emits compact notices after a successful transaction. Redis Pub/Sub is best effort. It has no replay or exactly-once guarantee, and delivery order is not authoritative. A notification failure does not roll back a successful REST mutation. The browser deduplicates recent event IDs, refreshes affected queries, and applies current file data only if its revision has not moved backwards. A clean editor adopts newer committed source. A dirty editor retains its draft and offers explicit reconciliation. Rejoining refreshes authoritative state and rebuilds presence. A visible connected workspace also reconciles periodically to recover missed notifications.

## Limits and deployment

Defaults are 60 connections per source IP per minute, eight concurrent sockets per user, 30 room joins per user per minute, eight activity updates per socket per second, and 4 KiB per incoming Engine.IO packet. The server uses the transport peer address for connection throttling. Set proxy-level limits when multiple clients share a proxy. Redis adapter publisher and subscriber connections are dedicated and use a DevColab namespace separate from BullMQ. Protected operations fail closed when their dependencies cannot be verified.

Proxies must forward WebSocket upgrades and preserve Origin. If polling is enabled for deployed clients, use sticky routing because Engine.IO polling session state is local to an instance. Use shared PostgreSQL, Redis, JWT settings and allowed origins across instances. Socket.IO connection-state recovery and durable replay are outside this design. Future AI progress can publish compact, session-scoped notices through the same checked delivery boundary and leave results in authoritative REST resources.

## Verification

```sh
pnpm infra:up
pnpm test:realtime
pnpm test:web
pnpm exec playwright install chromium
pnpm test:e2e
pnpm build
PLAYWRIGHT_PRODUCTION=1 pnpm test:e2e
```

The realtime integration suite binds two independent Socket.IO HTTP servers to free loopback ports and uses the actual Redis adapter. Both test suites use disposable PostgreSQL databases and unique Redis namespaces. The browser suite runs on ports 3002 and 4000. Set `DEVCOLAB_REALTIME_SCREENSHOTS=1` to capture the collaboration demonstrations.

## Review lifecycle hints

`review:changed` carries an opaque event ID, workspace ID, review ID and persisted review status. Each collaboration server checks committed PostgreSQL review rows during periodic validation for connected workspace rooms. It compares status, progress and execution ID and issues a hint when the observed state changes. The comparison is local to each socket. The existing Redis adapter continues to coordinate workspace presence and membership invalidation across instances.

Delivery uses the shared session-row lock and rechecks authentication and current membership before emitting. No upstream text, source, credentials, findings or execution identifiers are sent. Browser clients filter the session, deduplicate event IDs and invalidate authorized REST queries. Hints can coalesce or be missed and never overwrite REST state. Initial connection, reconnect and bounded polling recover the current persisted state. Terminal hints can occur only after the result transaction commits. Intermediate LangGraph agent progress is not carried by this transport.
