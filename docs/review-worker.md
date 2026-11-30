# Background AI reviews

The collaboration API accepts authenticated submissions while a separate BullMQ worker drains durable PostgreSQL review records. Ordinary development can leave the worker and provider execution disabled. The application displays persisted review history through the existing member-scoped reads.

## Submission and snapshots

Send `POST /api/sessions/:sessionId/reviews` with the current auth cookie, trusted origin, CSRF header, and an `Idempotency-Key` of 1–128 letters, digits, underscores or hyphens. The JSON body contains `files`, an explicit array of one to eight distinct `{ fileId, expectedRevision? }` entries, and optionally `agents`, a distinct subset of the four agent types. Omitting `agents` selects all four. A successful request returns HTTP 202 with `{ reviewId, status }`. The initial status is QUEUED. A replay returns the same review and its current status.

The existing workspace write lock authorizes the owner or active reviewer and rejects closed or archived sessions. Each file must be active and belong to that session. The transaction stores the exact latest revision of each selected file. An expected revision must match at acceptance, and later edits do not change what the worker reads. The review, agent selection, configured output limit, requester and all revision references commit together.

The idempotency key is scoped by session and requester. Ordering files or agents differently preserves the canonical request identity. Reusing the key for a different selection or expected revision returns 409 `CONFLICT`. Other errors include 400 `INVALID_REQUEST`, 401 `UNAUTHORIZED`, 403 `FORBIDDEN`, 404 `NOT_FOUND`, and 409 `INVALID_LIFECYCLE`, `REVISION_CONFLICT` or `RESOURCE_LIMIT`. Existing write throttling applies.

## Delivery and recovery

PostgreSQL acts as the durable dispatch source. The worker process periodically checks accepted and queued rows whose retry time has arrived, and running rows whose leases have elapsed. It submits a BullMQ job to `devcolab:reviews` with the review UUID as its job ID and a payload containing only `reviewId`. It can restore missing jobs after Redis restart or a failed dispatch. Finished Redis jobs can be replaced when the database still requires execution. Pre-Phase 8 history has no submission key and is excluded from dispatch.

Workers atomically claim a database row under a lock, reserve budget, and assign a fresh execution UUID and lease. A completion transaction locks the same row and requires the current UUID, RUNNING status and an unexpired lease. It writes attempts, findings and the terminal review status together. A failed write rolls back the transaction. A process killed before completion leaves a reclaimable lease. A delivery after a terminal commit is a no-op. PostgreSQL is authoritative. Redis delivery and model invocation can repeat following ambiguous failure, even when persistence is idempotent.

The separate process uses a dedicated blocking Redis worker connection. SIGINT and SIGTERM stop new work and wait for in-flight processing. The configured HTTP deadline plus ten seconds bounds shutdown. A forced exit is recovered by lease expiration.

## Internal service and execution limits

The worker sends only immutable snapshots, selected agents and bounded execution options to FastAPI's authenticated `POST /internal/v1/reviews/execute` route. The client requires HTTPS outside loopback, disallows redirects, validates correlated IDs, attempts, findings and source coordinates, and limits response size. An overall HTTP deadline covers connection and response. The default 55-second HTTP deadline covers the Python default 45-second review deadline. The default lease is 70 seconds. Keep the lease at least five seconds longer than the HTTP deadline.

The default permits one simultaneous review across worker instances, two active reviews per requester and 20 globally. Admission bounds source and path bytes and the estimated cost of sending the full selection to each agent. Reservation estimates use 900 tokens of fixed overhead plus source/path bytes, 70 tokens per file, and the configured output token cap, multiplied by the number of agents. The conservative default 512-byte envelope can be further reduced by the budget for a four-agent review. Submit smaller source or select fewer agents if an otherwise valid review exceeds budget.

A PostgreSQL rolling-window reservation coordinates candidate requests across processes. Defaults are 20 requests and 7,600 estimated tokens per minute and 800 requests and 180,000 estimated tokens per day. A constrained review is deferred until budget can be checked again. Estimates and local reservations do not account for outside consumers or guarantee provider quotas. Worker execution requests cap Python at one attempt per selected agent and 768 output tokens by default. Python's ordinary internal requests retain their own settings.

BullMQ transport jobs use one attempt. The database schedules retries for transient HTTP boundary failures, including connection failures, timeouts, 429 and temporary 5xx, with bounded exponential backoff and jitter. A 429 honors a retry header up to one hour. Authentication, missing provider configuration, malformed output and invalid requests are terminal at the worker boundary. The default database limit of two claims means up to eight provider requests for four agents, including ambiguous crash recovery; the configured hard limit is three claims. A structured Python result, including all-agent failure or partial completion, is persisted without rerunning the graph.

## Persisted history and progress

The additive migration stores submission identity, dispatch and lease metadata, budget reservations, agent execution and provider metadata, and finding provenance. The existing foreign keys continue to anchor findings to an exact reviewed file and a real attempt. Each consolidated finding has a unique fingerprint within its review. Its first origin is the primary foreign key for compatibility and the remaining validated origins are retained with attempt IDs in JSON. Agent filters match all origins. A timed-out graph maps to FAILED or PARTIAL depending on whether any agent completed. Agents that never invoked a provider have no fabricated attempt row.

Review details expose persisted progress and sanitized failures. Acceptance, dispatch, running, retry deferral, budget deferral and terminal results reflect current database state. The worker does not expose intermediate agent progress. The FastAPI HTTP contract still returns terminal results. Python's in-process lifecycle events are not streamed, and agent started or retrying events are not synthesized from final outcomes. Phase 9 publishes member-scoped Socket.IO hints from committed review state. These hints cover the review lifecycle. Agent cards display recorded attempts from the authorized API.

## Start and test

Apply the migration and start the services with existing commands. Set the same generated `AI_INTERNAL_SECRET` in ignored `apps/collab-server/.env` and `apps/ai-service/.env`. Use a high-entropy value with at least 32 printable ASCII characters and no spaces. The worker sends it as a bearer credential. Its `AI_SERVICE_URL` defaults to `http://127.0.0.1:8000`. Keep provider keys in the AI service file. Set `AI_REVIEW_WORKER_ENABLED=true` in the collaboration service environment. The worker and API should share the non-secret review settings from `apps/collab-server/.env.example`.

```sh
pnpm db:deploy
pnpm dev:ai
pnpm dev:collab
pnpm worker:reviews
```

The compiled entry point is `pnpm --filter @devcolab/collab-server start:reviews` after building. Deterministic integration uses an isolated PostgreSQL test database, an isolated Redis queue, the real FastAPI application with a synthetic provider, and the real graph.

```sh
uv sync --project apps/ai-service --locked
pnpm test:reviews
```

Live Groq execution through the complete worker pipeline remains unverified. Phase 7 verified the standalone Groq graph, and Phase 8 verified the full worker path with deterministic providers. The following separate command is for explicitly approved live verification. Confirm free quota and configure the ignored AI-service file with a Groq key and both live flags. The command runs one synthetic bug detection task via Groq `openai/gpt-oss-20b`, with one worker claim, one provider attempt and at most 768 completion tokens.

```sh
DEVCOLAB_APPROVE_LIVE_REVIEW=1 pnpm test:reviews:live
```

## Workspace integration

The [workspace interface](frontend.md#run-an-ai-review) now submits saved revisions and displays persisted status and findings. The worker's terminal FastAPI transport remains in place. Collaboration servers derive review-level freshness hints from committed PostgreSQL state.

For an explicitly approved browser live check, start the normal services, confirm free Groq quota, enable the worker, and set `AI_PRIMARY_PROVIDER=groq`, `GROQ_MODEL=openai/gpt-oss-20b` and `AI_LIVE_ENABLED=true` in the AI service's ignored environment. Select only **Bug Detection** for one small synthetic file, such as a function that subtracts where it promises to add. Submit once. Set `AI_REVIEW_ATTEMPTS=1` for the worker to bound this check to one claim, and use the default 768 output-token ceiling. Keep other pending reviews out of the live queue before enabling execution. This browser check is opt-in and is separate from deterministic testing.
