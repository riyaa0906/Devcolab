# DevColab architecture

## Phase 1 service boundaries

The [reference repository README](https://github.com/om952/devcolab#architecture) describes a Next.js frontend, an Express and Socket.IO boundary for collaborative sessions, a FastAPI and LangGraph backend for AI reviews, and a common TypeScript package. Its review workflow runs specialized agents in parallel and reports results and progress through the collaboration server.

DevColab’s Phase 1 adopted those service boundaries and standardized the liveness response across its services. Web and Express consume a type-only workspace export. FastAPI declares the wire format with a typed response and uses Pydantic Settings for its listener. The web launcher and collaboration server each validate listener settings at startup. Services start independently with local defaults and need no network dependencies beyond their HTTP listeners.

## Phase 2 infrastructure

DevColab Compose publishes PostgreSQL and Redis only on loopback and scopes the default network and two persistent volumes to the `devcolab` project. Redis requires authentication, enables append-only persistence and uses the `noeviction` policy so queue state cannot be silently evicted. Compose credentials go in an ignored root environment file. The development PostgreSQL bootstrap role has elevated privileges within the local instance. A deployed application should use separate migrator and restricted runtime roles.

The collaboration server owns one Prisma client with a bounded PostgreSQL pool and one lazy application Redis client. Listener shutdown drains HTTP requests, closes the queue and database client, then disconnects Redis. Readiness runs a SQL query and Redis PING concurrently, caps each result at 1.2 seconds and returns only dependency states. Liveness retains its Phase 1 contract. Missing connection URLs leave the relevant dependency unready, and malformed URLs are rejected at startup.

## Data model

| Model         | Relationship and identity                                                                                                               |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| User          | UUID identity and unique lowercase, trimmed email. Stores a password-hash field.                                                        |
| ReviewSession | UUID identity, required owner, and lifecycle status                                                                                     |
| SessionMember | Composite identity of session and user. Owner authority comes from the session, while membership identifies reviewers and viewers.      |
| CodeFile      | Stable UUID and unique relative path within a session.                                                                                  |
| FileRevision  | Append-only composite identity of session, file and positive version. Captures source, language and the path at that revision.          |
| Comment       | References an exact revision and an author membership in the same session.                                                              |
| AIReview      | Belongs to a session via the requesting membership. Optional unique queue job reference and review lifecycle.                           |
| AIReviewFile  | Append-only selection of one exact revision per reviewed file. Composite foreign keys bind the review and revision to the same session. |
| AgentRun      | Belongs to one review. Uniqueness by review, agent type and attempt preserves retry history.                                            |
| Finding       | Composite foreign keys bind both the agent attempt and the reviewed file to the same AI review.                                         |

The four agent types cover bug detection, security analysis, code quality, and test generation. Severity is ordered critical, high, medium, low, then info. Foreign keys restrict deletes and identity updates on referenced rows. Revisions and review file references also reject direct updates and deletes. Keep completed history by archiving sessions. An eventual retention or erasure workflow needs an explicit policy and controlled database changes.

Indexes support ownership and status lookup, memberships by user, revision comments by line, reviews by session and creation time, and findings by review and severity, agent, or file. Composite unique indexes also serve as foreign-key targets for session and review integrity.

The migration adds SQL checks for normalized email, relative paths, positive revisions and attempts, one-based ordered line ranges, timestamp order, and a narrow failure-code format. Triggers enforce immutability and compare the end line with the selected revision's source. Line numbering counts LF separators and treats a trailing newline as an empty final line. Prisma schema diff covers Prisma-managed structures. The live constraint smoke check exercises custom SQL and rolls back its temporary fixtures.

The API creates owner membership with the session, guards membership changes and enforces role permissions in workspace transactions. It allocates revisions atomically and commits the immutable review file set before the worker enqueues the review. The worker guards lifecycle transitions and writes symbolic failure codes. Normalize paths and source line endings consistently before persisting them. Restrict production database privileges, including direct deletion, writes to archival records, and TRUNCATE.

## Queue lifecycle

The review queue is `devcolab:reviews`, using BullMQ's prefix option. Its payload contains only a review ID, and PostgreSQL retains the source and results. The queue helper defaults to three attempts with exponential backoff for generic callers. Phase 8 dispatch overrides this with one transport attempt and database-scheduled execution retries. Completion retention is capped at one day or 1,000 jobs. Failure retention is capped at seven days or 5,000 jobs. BullMQ applies retention lazily as jobs finish. Application Redis operations use bounded retry and command settings. The review worker uses its own blocking connection with unlimited per-request retries.

Phase 8 uses the review UUID as the BullMQ job ID, reconciles durable queued reviews when enqueueing fails, and treats Redis retention as temporary deduplication. The worker tolerates redelivery, acquires reviews through a guarded state transition, and records agent attempts and findings transactionally. PostgreSQL remains the source of truth for effective idempotency across retries and queue retention. The temporary verification worker uses its own queue and removes that queue after success, retry, and terminal failure checks.

## Phase 3 authentication

The Express app mounts authentication separately from process liveness and dependency readiness. The auth router composes origin checks, CORS, cookie parsing, CSRF, Redis throttling, input schemas, and authentication services. Token and password primitives are separate from PostgreSQL session persistence. The shared package exports the public request, profile, and error contracts.

Protected handlers compose a database-backed identity check with review-session permission middleware. Session ownership and membership are read from PostgreSQL. Authorization tests use fixture-only routes. See [Authentication API](authentication.md) for the API, permission matrix, migration, and browser flow.

## Phase 4 workspace API

The shared HTTP boundary applies the same cookie parsing, Origin checks, CORS and CSRF policy to workspace routes. The core router delegates validation and operations to session, membership, file, comment, history and dashboard modules. Scoped operations acquire a PostgreSQL session lock before reading membership and executing Prisma queries. Dashboard aggregation uses a repeatable-read snapshot and caps recent activity.

Migration `20261128000003_workspace_lifecycle` adds nullable revocation, file archive and comment deletion timestamps. Existing records remain active. It replaces the membership user index with a user and revocation index and adds indexes for session ordering and active-file lookup. Existing foreign keys and revision triggers remain in force. See the [core API](core-api.md) for endpoint contracts, the permissions matrix and editor conflict handling.

## Phase 5 frontend

Next.js client components consume the Express REST contract through a credentialed API client and TanStack Query. A shared provider handles identity, query-cache boundaries and theme preference. The workspace separates local drafts from persisted revision snapshots. Monaco's client-only wrapper loads workers and language assets from the pinned same-origin distribution. The frontend owns presentation and draft state, while authorization and revision correctness remain enforced by Express and PostgreSQL. See the [frontend guide](frontend.md).

## Phase 6 real-time collaboration

Express and Socket.IO share the collaboration HTTP listener. REST mutations publish ID-only notifications after commit. The Redis adapter forwards notices across instances, and receiving instances recheck room authorization before delivering. Presence aggregates live authorized sockets. The client reconciles REST data through TanStack Query and keeps the local draft separate from saved revisions. See [real-time collaboration](realtime.md).

## Phase 7 AI review

The FastAPI service runs the [internal LangGraph review workflow](ai-review.md) against caller-provided immutable snapshots. Four bounded branches independently analyze the same prepared input and return validated findings with per-attempt provenance. The application backend retains responsibility for queue consumption and persistence. Phase 9 added browser hints based on persisted review state.

## Phase 8 background review execution

The [review worker](review-worker.md) reconciles durable PostgreSQL reviews into BullMQ and invokes the internal AI service asynchronously. Database leases fence concurrent executions, shared rolling reservations bound provider demand, and one result transaction commits attempts, provenance and terminal history.

## Phase 9 workspace AI review

The workspace submits explicit immutable revision selections through the existing authenticated asynchronous route. Collaboration servers observe committed lifecycle changes in PostgreSQL and provide membership-checked Socket.IO invalidation hints. The browser reads authoritative history through REST and uses bounded polling for recovery. Phase 9 adds no database migration.

## Phase 10 evaluation and observability

The [evaluation harness](ai-evaluation.md) separates labelled synthetic contract verification from adjudicated model quality. The collaboration worker and AI service can emit correlated, sanitized JSON timing events locally. Review delivery continues to use committed database state and membership-checked hints. See the [performance and security guide](performance-security.md).

## System architecture

```mermaid
flowchart LR
    Web[Next.js, React and Monaco] -->|HTTPS REST| Express[Express API]
    Web <-->|Authorized messages| Socket[Socket.IO]
    Express --- Socket
    Express -->|Prisma transactions| PG[(PostgreSQL)]
    Socket -->|Presence and cross-instance fanout| Redis[(Redis)]
    Bull[BullMQ] --- Redis
    Bull -->|Job delivery| Worker[Dedicated review worker]
    Worker -->|Reconcile and enqueue| Bull
    Worker -->|Claims, budget and result transactions| PG
    Worker -->|Bearer-authenticated HTTP| API[FastAPI]
    API --> Graph[LangGraph]
    Graph --> Bug[Bug Detection]
    Graph --> Security[Security Analysis]
    Graph --> Quality[Code Quality]
    Graph --> Tests[Test Generation]
    Bug & Security & Quality & Tests --> Groq[Groq adapter]
    Bug & Security & Quality & Tests --> Gemini[Gemini adapter]
```

The web and backend have independent lifecycles. Next.js serves the UI while Express owns authorization, revision transactions, and the HTTP server used by Socket.IO. FastAPI keeps Python provider libraries, schema validation, and inference deadlines outside the collaboration process. LangGraph fans out work to independent agents and consolidates validated results. Parallel branches reduce the need to wait for one agent before starting another, while provider concurrency limits and shared quotas bound contention. One configured primary provider handles execution, with an explicitly configured fallback available for eligible transient failures.

BullMQ gives the worker a delivery mechanism and isolates slow provider work from REST requests. Redis also coordinates realtime fanout and transient presence. PostgreSQL owns membership, saved revisions, idempotency, dispatch intent, execution leases and findings. Redis delivery can repeat or disappear while the committed review remains recoverable. Immutable revisions bind an annotation to the text and line range that produced it. Persistent edits use optimistic revision checks and manual reconciliation; presence and cursor data never merge document text.

## AI review sequence

```mermaid
sequenceDiagram
    participant UI as Browser
    participant API as Express
    participant DB as PostgreSQL
    participant Q as Redis and BullMQ
    participant W as Review worker
    participant AI as FastAPI and LangGraph
    UI->>API: Authenticated submission with idempotency key
    API->>DB: Check membership, idempotency and expected revisions
    API->>DB: Commit immutable snapshots, review and dispatch intent
    API-->>UI: HTTP 202 and review ID
    W->>DB: Reconcile committed dispatch intent
    W->>Q: Enqueue review ID
    Q->>W: Deliver review ID
    W->>DB: Atomically claim lease and reserve budget
    W->>AI: Authenticated execution request
    AI->>AI: Run selected agents in parallel and validate findings
    AI-->>W: Structured terminal response
    W->>W: Validate correlation, attempts and source references
    W->>DB: Fence and atomically persist findings, attempts and status
    API->>DB: Observe committed lifecycle
    API-->>UI: Socket.IO lifecycle hint
    UI->>API: Request authorized review history
    API->>DB: Read persisted results and snapshot references
    API-->>UI: Review, findings and historical source
```

## Persisted review lifecycle

```mermaid
stateDiagram-v2
    [*] --> QUEUED: Accepted
    QUEUED --> QUEUED: Budget deferral
    QUEUED --> RUNNING: Claim and reserve
    QUEUED --> FAILED: Impossible budget or exhausted execution
    RUNNING --> RUNNING: Expired lease reclaimed
    RUNNING --> QUEUED: Retry or budget deferral at reclaim
    RUNNING --> COMPLETED: Successful result
    RUNNING --> PARTIAL: Some agents completed
    RUNNING --> FAILED: Terminal failure or exhausted execution
    COMPLETED --> [*]
    PARTIAL --> [*]
    FAILED --> [*]
    state "CANCELLED (schema value)" as CANCELLED
```

`CANCELLED` is a persisted enum value with no cancellation transition in the current submission and worker flow. Accepted, dispatched and deferred progress and agent attempt statuses are separate from review status. Browser updates are membership-scoped hints from persisted state. The UI retrieves attempts and findings through authorized REST calls.

## Failure recovery

```mermaid
flowchart TD
    Intent[Committed review and durable dispatch intent] --> Reconcile[Reconcile pending or expired work]
    Reconcile --> Queue[BullMQ delivery]
    Queue --> Claim{Eligible claim and budget?}
    Claim -->|Temporarily blocked| Reconcile
    Claim -->|Claim granted| Lease[New execution ID and bounded lease]
    Claim -->|Already terminal| Noop[End delivery]
    Lease -->|Worker lost or result ambiguous| Expiry[Lease expires]
    Expiry --> Reconcile
    Lease -->|Structured terminal response| Fence{Same execution ID and live lease?}
    Fence -->|Stale| Discard[Discard late response]
    Fence -->|Current| Write[Atomically write attempts, findings and terminal outcome]
    Write --> Partial[Partial results retain completed agents' findings]
```

Database idempotency binds a key to the request payload and prevents duplicate logical submissions. Execution fencing prevents a late worker from overwriting a newer claim. A provider call can still repeat after a crash or ambiguous network outcome. [Worker delivery and budget details](review-worker.md)
