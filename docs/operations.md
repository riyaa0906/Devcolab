# Local setup and production readiness

## Local setup

From the repository root, install the versions in the [README](../README.md#getting-started). Use unique local database and Redis passwords and put the corresponding URL-encoded values in the database and Redis URLs. Generate the JWT key and internal AI secret independently with `openssl rand -hex 32`. Put the JWT key in the ignored root file and keep each secret out of command history, logs and Git.

| File                                                                       | Settings                                                                                                          |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Root `.env` ⇐ [template](../.env.example)                                  | Compose names and passwords, `DATABASE_URL`, `REDIS_URL`, `AUTH_JWT_SECRET`, trusted origins and workspace limits |
| `apps/web/.env` ⇐ [template](../apps/web/.env.example)                     | Web bind address and port, browser-facing `NEXT_PUBLIC_COLLAB_ORIGIN`                                             |
| `apps/collab-server/.env` ⇐ [template](../apps/collab-server/.env.example) | Collaboration bind address, Socket.IO limits, worker switches, `AI_SERVICE_URL`, `AI_INTERNAL_SECRET` and budgets |
| `apps/ai-service/.env` ⇐ [template](../apps/ai-service/.env.example)       | AI bind address, matching `AI_INTERNAL_SECRET`, provider settings and execution deadlines                         |

Copy the service templates only if configuration is needed, using `cp -n` to preserve existing files. The worker and AI service use the same independent bearer secret with at least 32 printable ASCII characters and no whitespace. The default internal URL is `http://127.0.0.1:8000`. Set `AI_REVIEW_WORKER_ENABLED=true` on the worker only when it should process reviews. The API can accept durable work while the worker is offline. With live execution disabled, a regular AI service has no live provider, so use the deterministic test fixtures for an end-to-end review without keys. The worker fixture is used by `pnpm test:reviews`, `pnpm test:reviews:perf`, and `pnpm test:e2e`.

After `pnpm infra:up`, run `pnpm db:generate`, then `pnpm db:deploy`. Use `pnpm db:status` to inspect applied migrations and `pnpm db:diff` to compare the configured database with the schema. Use `pnpm db:migrate --name <name>` only against a development database with shadow database privileges. `pnpm db:seed` installs synthetic demonstration fixtures. `pnpm infra:stop` preserves named volumes. PostgreSQL initialization credentials are applied when the volume is created. Rotate the database role before changing existing connection credentials.

```sh
pnpm dev:web      # 127.0.0.1:3002
pnpm dev:collab   # 127.0.0.1:4000
pnpm dev:ai       # 127.0.0.1:8000
pnpm worker:reviews
```

PostgreSQL and Redis are published on loopback ports 5433 and 6380 respectively. Run the following health checks against running services.

```sh
curl --fail http://127.0.0.1:3002/api/health
curl --fail http://127.0.0.1:4000/health
curl --fail http://127.0.0.1:4000/health/ready
curl --fail http://127.0.0.1:8000/health
```

`pnpm verify:health` starts and stops its own processes. `pnpm verify:ready` needs port 4000 free and temporarily stops and restores the DevColab Redis container. Use a disposable stack or an idle DevColab development stack for that check. `pnpm verify:db` verifies constraints with rolled-back changes and requires the synthetic seed. `pnpm verify:queue` removes its own smoke queue. [Evaluation commands](ai-evaluation.md) · [Performance test](performance-security.md)

## Provider-enabled development

Keep both live flags false for standard verification. For explicitly approved provider use, configure the chosen provider key only in the ignored AI service environment and set `AI_LIVE_ENABLED=true`. Groq `openai/gpt-oss-20b` is the development default and Gemini `gemini-3.1-flash-lite` is optional. Leave `AI_FALLBACK_PROVIDER` empty to use only the primary. The separate `AI_LIVE_TEST_ENABLED` gate is for bounded approved tests. Review source handling and quota before enabling either path. [Provider guide](ai-review.md) · [Worker guide](review-worker.md)

## Production readiness

Build with `pnpm build`. Supply the public collaboration origin when building the web bundle because Next.js embeds `NEXT_PUBLIC_` values. Apply reviewed migrations once as an explicit release step. Run separate supervised processes for the web, collaboration server, worker, and AI service.

```sh
pnpm --filter @devcolab/web start
NODE_ENV=production pnpm --filter @devcolab/collab-server start
NODE_ENV=production pnpm --filter @devcolab/collab-server start:reviews
(cd apps/ai-service && uv run --locked python -m app)
```

- Terminate HTTPS at a trusted proxy, preserve Socket.IO connectivity, configure exact HTTPS `AUTH_ALLOWED_ORIGINS`, and enforce `AUTH_COOKIE_SECURE=true`. Use compatible site and cookie boundaries for the web and API. Keep PostgreSQL, Redis and the internal AI service private.
- Store signing, database, Redis, provider and internal bearer credentials in a secret manager. The worker requires HTTPS to a non-loopback AI endpoint and rejects redirects. Manage rotation and least-privilege roles outside the application.
- Configure deployment database and Redis connection URLs with appropriate TLS and network policy. Size pools, retain durable PostgreSQL backups, exercise restores, and keep BullMQ Redis on a non-evicting instance. Plan migration roll-forward and rollback procedures before deployment.
- Use discovery and supervision to separate liveness and readiness. Collaboration readiness probes the database and Redis and returns HTTP 503 on dependency failure. FastAPI liveness alone does not establish provider availability. Allow sufficient shutdown time for active requests and worker closure. Expired leases allow reclaim after abrupt termination.
- Match worker concurrency, minute and day reservations, output limits, provider quota, and AI deadlines. Watch queue age, stuck leases, failure rates, readiness, and token reservations. Optional JSON telemetry omits source and credentials, but still contains operational identifiers. Apply access, retention and aggregation policies to these records.
- Provision TLS, private networking, backups, alerting and secret management outside the app. Production traffic and hosted CI have yet to be verified. Dedicated PostgreSQL outage and FastAPI restart drills remain open. [Security and reliability evidence](performance-security.md)
