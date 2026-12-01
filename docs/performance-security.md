# Performance, reliability and security

## Deterministic load sample

Run the measured workflow with local DevColab PostgreSQL and Redis after installing the locked Python environment.

```sh
uv sync --project apps/ai-service --locked
pnpm test:reviews:perf
```

The test provisions a disposable database and an isolated Redis prefix. Supertest invokes the real Express stack with authenticated synthetic accounts. Submissions enter PostgreSQL, dispatch through real BullMQ and reach the FastAPI fixture over HTTP. LangGraph runs one selected agent per review with a deterministic provider delay of 120 ms. Two clients submit in pairs and the worker allows two active executions. The test uses a 25 ms dispatch interval and elevated synthetic-only worker reservations to keep the sample bounded without waiting on provider quotas. Four warm-up reviews precede 24 measured reviews. This run used Darwin 23.0.0 on arm64 with eight logical CPUs available to Node.

| Measurement                                   | P50 in ms | P95 in ms | Maximum in ms |
| --------------------------------------------- | --------: | --------: | ------------: |
| Submission HTTP                               |     33.34 |     72.47 |         86.93 |
| Acceptance to worker claim                    |        32 |        60 |            81 |
| Worker claim to terminal database timestamp   |       164 |       232 |           306 |
| Worker to AI service HTTP and response checks |       129 |       157 |           212 |
| Result persistence transaction                |        13 |        58 |            61 |
| Authorized result retrieval HTTP              |     18.52 |     39.83 |         42.01 |
| Submission through observed result retrieval  |    274.86 |    430.78 |        465.50 |

All 24 measured reviews completed. The sample produced 6.01 completed reviews per second over the measured loop, which includes fixture preparation between pairs. Warm-up end-to-end P50 was 221.73 ms and the maximum was 322.88 ms. Each percentile uses nearest-rank ordering. There is no breakdown of transport, SQL or OS scheduling below the instrumented boundaries. Polling contributes to end-to-end time. The sample is small and local, and the deterministic delay is deliberately controlled. These results do not establish production throughput, stable tail percentiles or live provider latency. There is no matched Phase 9 infrastructure measurement.

The [Phase 10.1 provider pilot](ai-evaluation.md#phase-101-live-pilot) and [single live browser review](review-worker.md#phase-101-browser-verification) report their own provider and lifecycle timings. The samples are too small to estimate production latency or compare deployment performance.

## Local observability

Set `AI_REVIEW_LOG_JSON=1` in the ignored environment files for the collaboration server and AI service. JSON records appear on each service's stdout. Filter for `reviewId`, then `executionId` and `runId` where available. The collaboration server emits acceptance acknowledgments after commit, dispatch, successful claim and queue wait, budget deferral, internal HTTP duration, retries, and persistence duration after the result transaction. The AI service emits graph lifecycle events and provider-attempt timings, outcomes and available input, completion and reasoning usage. A review execution record includes total graph time. Timeout attempts canceled before an attempt log and transport errors without usage can have missing counts. An accepted replay may emit another acknowledgment for the same review.

The events contain only selected identifiers, statuses and measurements. Source, prompts, user credentials, arbitrary upstream diagnostic details and reasoning text stay out of these records. Logging is off by default. There is no external exporter. Local JSON records make timing boundaries testable without introducing a tracing dependency or telemetry account. The worker still receives terminal FastAPI results. Socket.IO still distributes membership-checked hints from persisted state.

## Reliability verification

The deterministic worker suite uses the real database, Redis, BullMQ and the FastAPI fixture. It covers post-acceptance Redis recovery, killed claim processes, lease recovery and stale-worker fencing, repeat delivery, partial and all-agent failure, malformed responses and invalid provenance, transactional rollback and connection retry exhaustion. Phase 10 adds HTTP 429 injection and checks that a second claim cannot bypass the returned Retry-After window. Existing Python tests cover provider errors, timeouts and terminal aggregation. Existing browser and two-instance Socket.IO tests cover refresh, disconnect, revocation, room isolation and saved history. The readiness script stops and restores only the DevColab Redis container. Dedicated destructive PostgreSQL outage and FastAPI restart drills were outside this deterministic run. Their failure modes are covered in part by database rollback, worker termination and bounded loopback transport failures.

## Security review

| Area                                        | Evidence or control                                                                                                                                                                                                 | Remaining consideration                                                                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Authentication and session fixation         | Signed short-lived access credentials, rotating refresh state and revoke checks exercised by the auth suite                                                                                                         | Secret distribution and production cookie configuration remain deployment responsibilities                                                       |
| CSRF, CORS and workspace authorization      | Trusted origin, CSRF header, workspace transaction checks, and cross-session tests                                                                                                                                  | Run browser clients on configured trusted origins                                                                                                |
| Realtime authorization                      | Membership and authentication rechecked under the shared session lock before delivery, with tests for revocation and foreign rooms                                                                                  | Hints are best-effort and REST remains authoritative                                                                                             |
| Untrusted model output and rendering        | Schema checks, authenticated correlation, strict ID and source-line validation, React text rendering and read-only Monaco                                                                                           | A structurally valid explanation can contain incorrect claims                                                                                    |
| Request and queue inputs                    | Bounded files, lines, finding counts, queue UUID checks and worker leases                                                                                                                                           | Approximate provider reservation does not account for unrelated callers                                                                          |
| Internal communication and SSRF             | Service URL is operator-configured, requires HTTPS away from loopback, rejects URL credentials and path/query overrides, and disables redirects. Phase 10 also rejects line breaks and whitespace in worker secrets | Trusted deployment configuration and egress control remain important since an operator can choose a remote HTTPS host                            |
| Source confidentiality and prompt injection | Source is sent as untrusted data and never executed. Existing redaction now covers recognizable unquoted uppercase credential assignments. Output and logs have separate guards                                     | Pattern matching can miss custom, split or encoded credentials. The approved provider can receive eligible source when live execution is enabled |
| Storage and review history                  | Immutable snapshots, transaction-fenced persistence, restrictive foreign keys, idempotency and authorization tests                                                                                                  | Retention, backups and deployment access controls require operational policy                                                                     |

`pnpm audit --prod --json` initially reported one high-severity advisory for Prisma's transitive `effect` 3.20.0. The targeted override uses `effect` 3.22.1 for `@prisma/config` 7.10.1. A repeat production audit reported zero findings across 417 dependencies. Revisit the override when Prisma updates its dependency. [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw)

`uv audit --locked --no-dev --output-format json` reported zero known findings across 47 packages. These snapshots cover production dependency metadata available to npm and OSV. They do not establish that DevColab has no vulnerabilities. The regression exercises used only local synthetic accounts, source and services.

## Phase 11 dependency verification

The December 1, 2026 npm audit identified a critical Windows batch-process advisory affecting transitive `cross-spawn` 7.0.6 through Prisma tooling and ESLint. The lockfile now constrains the affected 7.x range to the patched 7.1.0 release and retains the Prisma-specific Effect override. Both the production-only and full npm audits reported zero vulnerabilities after the change. The Python OSV audits reported zero findings across 47 production and 59 total packages. Audit results reflect the advisory data available at verification time. [Cross-spawn advisory](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)
