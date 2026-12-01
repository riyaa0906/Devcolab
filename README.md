# DevColab

DevColab combines real-time collaborative code review with asynchronous AI-assisted analysis. Reviewers share workspace activity and discuss code while a separate worker analyzes saved revisions and stores findings against the exact source it reviewed.

![DevColab workspace with a live AI finding highlighted in Monaco](docs/screenshots/live-groq-source.png)

## How it works

A code review often outlives the version of the file that started it. DevColab keeps each review tied to immutable revisions so comments, findings, and line references remain useful after a newer save. Team members see presence, cursors, selections, and persisted review updates through Socket.IO. Saves use version checks and explicit conflict reconciliation.

- **Review together.** Create role-scoped workspaces, manage files, discuss lines, compare revisions, and navigate stored findings in Monaco.
- **Run focused analysis.** Select Bug Detection, Security Analysis, Code Quality, or Test Generation. LangGraph can run all four concurrently.
- **Retrieve results after refresh.** The API accepts work with HTTP 202. PostgreSQL retains dispatch intent, immutable source, attempts, terminal status, and finding provenance. A dedicated BullMQ worker reserves budget, holds an execution lease that can expire, and writes results atomically under an execution fence.
- **Inspect the evidence.** Severity filters, historical source navigation, and independent agent outcomes make partial results usable.

```mermaid
flowchart LR
    Web[Next.js and Monaco] -->|REST| API[Express]
    Web <-->|Lifecycle hints and presence| Socket[Socket.IO]
    API --> SQL[(PostgreSQL via Prisma)]
    Socket --> Redis[(Redis)]
    Queue[BullMQ] --- Redis
    Queue -->|Job delivery| Worker[Review worker]
    Worker -->|Reconcile and enqueue| Queue
    Worker --> SQL
    Worker -->|Authenticated HTTP| AI[FastAPI]
    AI --> Graph[LangGraph]
    Graph --> Agents[Bug detection, security, quality, tests]
    Agents --> Provider[Groq or Gemini]
```

The frontend uses Next.js, React, TypeScript, Tailwind CSS, and Monaco. Express and Socket.IO serve the workspace. PostgreSQL is authoritative, with Prisma for schema and persistence. Redis supports realtime coordination and BullMQ delivery. FastAPI and LangGraph handle provider execution and validation in Python. See the [architecture and four diagrams](docs/architecture.md) and [worker recovery guide](docs/review-worker.md).

## Screenshots

[Landing page](docs/screenshots/landing.png) · [Dashboard](docs/screenshots/dashboard.png) · [Collaborator presence](docs/screenshots/realtime-participants.png) · [Review setup](docs/screenshots/review-configuration.png) · [Live filtered findings](docs/screenshots/live-groq-findings.png) · [Partial results](docs/screenshots/review-partial.png) · [Light theme](docs/screenshots/review-light-history.png) · [Full gallery](docs/screenshots/README.md)

## Getting started

Use Node.js 22.21 or newer within 22.x, pnpm 9.15.9, CPython 3.13, uv 0.13.9 (verified version), and Docker with the Compose plugin.

```sh
pnpm install --frozen-lockfile
uv sync --project apps/ai-service --locked
cp -n .env.example .env
chmod 600 .env
```

Set unique PostgreSQL and Redis passwords and the corresponding URL-encoded values in `DATABASE_URL` and `REDIS_URL`. Generate an independent `AUTH_JWT_SECRET` with `openssl rand -hex 32` and enter it in the ignored root `.env`. Keep the password and database names consistent with Compose. Application-level worker settings and provider credentials belong in the ignored service files described in [local setup](docs/operations.md#local-setup).

```sh
pnpm infra:config
pnpm infra:up
pnpm infra:check
pnpm db:generate
pnpm db:deploy
pnpm db:seed  # optional synthetic fixtures
pnpm dev
```

Open [the local workspace](http://127.0.0.1:3002). To launch separately, run `pnpm dev:web`, `pnpm dev:collab`, and `pnpm dev:ai` in separate terminals. Start `pnpm worker:reviews` in another terminal after configuring the matching internal bearer secret and enabling the worker. Local provider-free verification uses deterministic fixtures. Live execution, live tests, and automatic provider fallback are opt-in. [Local setup and health checks](docs/operations.md) · [Provider configuration](docs/ai-review.md)

## Verification and evaluation

```sh
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test:ai
pnpm test:web
pnpm test:auth:unit
pnpm test:core:unit
pnpm test:auth
pnpm test:core
pnpm test:realtime
pnpm test:reviews
pnpm test:reviews:perf
pnpm exec playwright install chromium
pnpm test:e2e
pnpm build
```

The test inventory contains 197 distinct deterministic cases, including the dedicated performance scenario. The GitHub Actions workflow runs locked installs, static checks, unit and integration tests, migrations, a production build and Chromium coverage. Hosted execution awaits publication.

| Evidence                     | Result                                                                                                                                                                      |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Synthetic evaluation         | 30 annotated cases, 15 development, 15 held-out, 11 clean controls                                                                                                          |
| Deterministic infrastructure | Four warm-ups, 24 measured reviews, two concurrent, 274.86 ms P50, 430.78 ms P95, 465.50 ms maximum                                                                         |
| Live Groq verification       | Eight first-attempt completions across the matched pilot and browser run. Four agents completed the one browser review in 2,468 ms from acceptance to persisted completion. |
| Matched two-case pilot       | 2,003 to 1,587 total tokens, about 20.8% lower. Phase 10 missed a conditional defect surfaced by Phase 9, and both profiles incorrectly flagged the clean TypeScript case.  |

A valid source reference establishes location. Semantic correctness requires adjudication. The omitted finding may explain some token savings. These samples establish neither general detection accuracy nor production-scale latency. [Evaluation methods and reports](docs/ai-evaluation.md) · [Performance and security](docs/performance-security.md)

## Security and limitations

Workspace operations enforce session and membership checks. The worker validates correlation and source coordinates, enforces provider budgets, and rejects stale writes. Provider-enabled reviews send eligible source to the configured provider after bounded redaction. Redaction cannot guarantee detection of all secrets.

Review notifications reflect committed lifecycle state. Intermediate agent output stays internal to FastAPI. Delivery and provider calls can repeat after ambiguous failures. Revision conflicts require reconciliation. Production deployment still requires TLS, managed credentials, backups, private service connectivity, and monitoring. [Production checklist](docs/operations.md#production-readiness)

## Repository and documentation

```text
.github/workflows/  Deterministic CI
apps/web/           Next.js UI and Monaco
apps/collab-server/ Express, Socket.IO and the review worker
apps/ai-service/    FastAPI, LangGraph and evaluation
packages/           Shared TypeScript contracts
prisma/             PostgreSQL schema and migrations
e2e/                Playwright scenarios
scripts/            Integration runner and health checks
docs/               Architecture, operating guides, evaluation evidence and screenshots
```

[Documentation index](docs/README.md) · [Publication checklist](docs/publication.md)

This is an independently implemented project. Project licensing is pending the owner’s decision. Third-party dependencies retain their own licenses.
