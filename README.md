# DevColab

DevColab is a collaborative code review platform. The repository contains three independently runnable HTTP services, shared TypeScript contracts, and a development PostgreSQL and Redis stack.

| Component            | Role                                                                                      | Local port |
| -------------------- | ----------------------------------------------------------------------------------------- | ---------- |
| Web                  | Next.js App Router, React, TypeScript and Tailwind CSS                                    | 3002       |
| Collaboration server | Express HTTP application with separate configuration, routing and startup modules         | 4000       |
| AI service           | FastAPI application served by Uvicorn, with typed settings and an isolated uv environment | 8000       |
| PostgreSQL           | PostgreSQL 16.14 through Prisma ORM                                                       | 5433       |
| Redis                | Redis 7.4.9 for the BullMQ queue                                                          | 6380       |

The collaboration server exposes dependency readiness separately from process liveness. The web and AI service health endpoints and collaboration liveness run without Docker or provider credentials.

## Repository layout

```text
apps/
  web/              Next.js frontend and /api/health route
  collab-server/    Express app and /health route
  ai-service/       FastAPI app, /health route and uv project
packages/
  shared-types/     TypeScript contracts consumed by web and Express
prisma/             Prisma schema and PostgreSQL migration SQL
docs/               Architecture notes
e2e/                Reserved for browser tests
scripts/            HTTP liveness and dependency recovery checks
```

## Local development

Use Node.js 22.21 or later in the 22.x line, pnpm 9.15.9, CPython 3.13, uv, and Docker with the Compose plugin. The scaffold was provisioned with Node.js 22.23.5, Python 3.13.1 and uv 0.13.9.

From the repository root, create your local configuration:

```sh
cp -n .env.example .env
chmod 600 .env
```

Set unique local passwords in `.env` and put the corresponding URL-encoded values in `DATABASE_URL` and `REDIS_URL`. Keep the PostgreSQL user and database names consistent with the database URL. Use the root `.env` for shared infrastructure settings so migration and application connections target the same instance. The initial PostgreSQL credentials are set when its volume is first initialized. Changing the environment later requires rotating the PostgreSQL role password in the database.

```sh
pnpm infra:config
pnpm infra:up
pnpm infra:ps
pnpm infra:check
```

Compose uses `postgres:16.14-alpine3.23` and `redis:7.4.9-alpine`, with separate DevColab volumes and loopback-only published ports. `pnpm infra:stop` stops the services while retaining their containers and data.

Install, initialize the schema and run the applications:

```sh
pnpm install --frozen-lockfile
uv sync --project apps/ai-service --locked
pnpm db:generate
pnpm db:deploy
pnpm db:seed # optional synthetic data for local development
pnpm dev
```

Alternatively, run these commands from the root in separate terminals:

```sh
pnpm dev:web
pnpm dev:collab
pnpm dev:ai
```

Each app defaults to loopback and its port in the table. To customize the listener, copy that app's `.env.example` to `.env` inside its directory and set the corresponding `*_HOST` and `*_PORT`. Exported environment variables take precedence. Restart the service after changing its listener. Both Node development services watch their source, and the AI service can be restarted manually after edits.

```sh
curl --fail http://127.0.0.1:3002/api/health
curl --fail http://127.0.0.1:4000/health
curl --fail http://127.0.0.1:4000/health/ready
curl --fail http://127.0.0.1:8000/health
```

## Database lifecycle

| Command                         | Purpose                                                      |
| ------------------------------- | ------------------------------------------------------------ |
| `pnpm db:generate`              | Generate the TypeScript client in the collaboration server   |
| `pnpm db:validate`              | Validate the Prisma schema                                   |
| `pnpm db:migrate --name <name>` | Create and apply a migration to a local development database |
| `pnpm db:deploy`                | Apply checked-in migrations                                  |
| `pnpm db:status`                | Check migration history                                      |
| `pnpm db:diff`                  | Compare the connected database and declared Prisma schema    |
| `pnpm db:seed`                  | Insert synthetic, repeatable development fixtures            |
| `pnpm db:studio`                | Start Prisma Studio on port 5555                             |

Review generated migrations before applying them to shared databases. Development migration generation needs a shadow database. The local PostgreSQL role initialized by Compose has the required privileges. See [architecture notes](docs/architecture.md) for SQL constraints, review history, and queue behavior.

`GET /health/ready` returns HTTP 200 when PostgreSQL and Redis are reachable and HTTP 503 when either is unavailable or unconfigured. Its response shows only dependency states. Each probe has a 1.2-second deadline.

## Quality checks

```sh
pnpm build
pnpm lint
pnpm typecheck
pnpm format:check
pnpm verify:health
pnpm verify:db
pnpm verify:queue
pnpm verify:ready
```

The web app uses Next.js with Webpack for development and production builds. The build bundles Next.js, compiles Express and emits shared declarations. The Python service runs directly from its source. Lint and type checks cover all three services, shared TypeScript types and the Python smoke-check script. Use `pnpm format` to apply formatting. The liveness check requires the three application ports to be free. Database verification requires the synthetic seed and rolls back its own writes. Queue verification removes its uniquely named smoke queue. Readiness verification requires a free port 4000 and temporarily stops and restores only the local DevColab Redis container. Run the HTTP smoke checks sequentially.

After a build, run `pnpm --filter @devcolab/web start` and `pnpm --filter @devcolab/collab-server start` in separate terminals to run the Node build outputs. The FastAPI entry point remains `uv run --locked python -m app` from `apps/ai-service`.

## Authentication

Set `AUTH_JWT_SECRET` in the ignored root `.env` to 32 random bytes encoded as hex. The other local defaults are in `.env.example`. For production, configure explicit HTTPS frontend origins, Secure cookies, and an independent signing key. See the [authentication API guide](docs/authentication.md) for the endpoint contracts and frontend flow.

```sh
pnpm db:generate
pnpm db:deploy
pnpm test:auth:unit
pnpm test:auth
pnpm dev
```

The integration suite requires the local DevColab PostgreSQL and Redis containers. It applies migrations in a disposable database and isolates its Redis keys.

## Core workspace API

The [core REST API guide](docs/core-api.md) documents sessions, participants, immutable revisions, comments, read-only AI review history and dashboard metrics. Apply the workspace migration with `pnpm db:deploy`.

```sh
pnpm test:core:unit
pnpm test:core
```

The core integration suite provisions an isolated local PostgreSQL database, applies all migrations, seeds synthetic history, and removes that database and its test-prefixed Redis keys on exit.

## Frontend workspace

Open `http://127.0.0.1:3002` after running `pnpm dev`. DevColab includes account registration, login, a dashboard, and a review workspace with Monaco, immutable revisions, discussions and stored AI review results. See the [frontend guide](docs/frontend.md) for API configuration, browser tests and screenshot capture.

## Real-time collaboration

Authorized participants see presence, cursor and selection activity, comment changes, and newly saved revisions. Persistent edits use the REST revision workflow. Run `pnpm test:realtime` for the two-instance Socket.IO checks and `pnpm test:e2e` for browser workflows. See the [real-time guide](docs/realtime.md).

## Internal AI code review

Phase 7 adds an authenticated FastAPI execution endpoint and four parallel LangGraph review agents. See the [AI review service guide](docs/ai-review.md) for provider configuration, privacy considerations and synthetic smoke tests. Run the deterministic suite with `pnpm test:ai`.

## Background AI review worker

Phase 8 adds authenticated review submission and a separate BullMQ worker that records results against immutable source snapshots. See the [background worker guide](docs/review-worker.md) for configuration, recovery, and the deterministic `pnpm test:reviews` suite.

## Workspace AI reviews

Start the AI service and review worker to submit reviews from the workspace. See the [frontend workflow](docs/frontend.md#run-an-ai-review), the [worker setup](docs/review-worker.md), and the [review lifecycle event contract](docs/realtime.md#review-lifecycle-hints).

## Evaluation and reliability

The [AI evaluation guide](docs/ai-evaluation.md) describes the annotated synthetic benchmark, semantic adjudication and explicitly gated live commands. The [performance and security guide](docs/performance-security.md) records deterministic infrastructure measurements, local telemetry and the security review.
