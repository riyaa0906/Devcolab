# Phase 7 AI review service

The internal FastAPI service analyzes immutable review snapshots with four specialized LLM passes. The fixed workflow shares the same bounded multi-file context across agents and lets each apply a separate rubric. LangGraph performs the fan-out and joins all four branches. A branch that was excluded from the request returns immediately.

```mermaid
flowchart LR
  start([START]) --> prepare[Prepare redacted snapshots]
  prepare --> bug[Bug detection]
  prepare --> security[Defensive security analysis]
  prepare --> quality[Code quality]
  prepare --> tests[Test suggestions]
  bug --> join[Join and consolidate]
  security --> join
  quality --> join
  tests --> join
  join --> finish([END])
```

- Bug detection looks for demonstrable logic, boundary, runtime and concurrency defects.
- Security analysis identifies potential weaknesses and gives defensive remediation grounded in the supplied context.
- Code quality focuses on maintainability, complexity, coupling and duplication.
- Test generation proposes coverage for specific regions, failure paths and state transitions. Suggested examples are untrusted text.

One compiled graph is reused. Per-invocation state contains the immutable request, prepared source, append-only finding and outcome reducers, and the consolidated result. Per-invocation runtime context records attempt histories, progress and completed results so the overall deadline can return completed work. There is no checkpointer or result persistence. Provider and review semaphores are shared within the service process.

## Internal HTTP API

Use `POST /internal/v1/reviews/execute` with JSON and `Authorization: Bearer <AI_INTERNAL_SECRET>`. The default listener is `127.0.0.1:8000`. The existing `GET /health` remains available without providers. The review endpoint uses constant-time comparison of the service credential and authenticates before reading the body. Only the internal caller should hold this credential. Use TLS if deploying over a network. Request and result contracts are available from `/openapi.json` and the shared TypeScript package.

The request contains `reviewId`, `executionId`, one to eight `files` and optionally a unique subset of `agents`. Both top-level IDs and every `fileId` are UUIDs. Each file carries its immutable `version`, validated relative `path`, language from the backend's supported list and exact `source`. Paths serve as labels. Empty and whitespace-only source is allowed for context and cannot receive findings. Lines count LF separators, including an empty final line. The service reads no application database.

HTTP 200 returns terminal execution status, attempts, findings with provenance, and counts for all five severities. Auth failure returns 401. The endpoint returns 413 for excessive body or configured source size, 415 for non-JSON, 422 for an invalid contract and 503 for missing primary configuration or capacity. Errors use symbolic codes and omit request and upstream error details. A client disconnect cancels work in progress.

| Limit            | Default and policy                                                                                                                                                                                                                       |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP body        | 320,000 bytes and five seconds to read                                                                                                                                                                                                   |
| Files and source | At most 8 files, 24,000 UTF-8 bytes per file, 48,000 hard total and 24,000 configured total                                                                                                                                              |
| Provider prompt  | At most 48,000 UTF-8 bytes including instructions, schema and redacted JSON. This is a conservative sizing proxy, not a provider tokenizer. Keep the selected model's context window above the configured prompt and completion budgets. |
| Provider output  | At most 2,048 completion tokens by default and 256,000 decoded response bytes; 8 findings per branch by default, hard limit 20                                                                                                           |
| Concurrency      | 2 admitted HTTP reviews and 4 concurrent provider calls per process by default                                                                                                                                                           |
| Deadlines        | 15 seconds per attempt, 35 per agent, 45 overall by default, including semaphore waits within those deadlines                                                                                                                            |
| Calls            | 2 attempts per branch by default, at most 8 calls per four-agent review; configurable hard maximum 12 including fallback                                                                                                                 |

Oversized source is rejected in full. No chunking or silent source truncation occurs. If serialized prompt size exceeds its budget, the branch reports `INPUT_LIMIT` before sending data.

## Providers, retries and privacy

The service calls the official HTTPS APIs directly through HTTPX. Gemini uses JSON Schema with `generateContent`. Groq uses Chat Completions with strict schema mode by default or the explicitly configured JSON object mode. Pydantic independently validates both. The strict Groq schema makes all properties required and closes nested objects. The service canonicalizes short category labels such as `Off By One` to `off-by-one` before checking the slug constraint. Snapshot identity and line ranges are always checked against the request. Groq with `openai/gpt-oss-20b` is the recommended development default. Gemini with `gemini-3.1-flash-lite` is an optional secondary provider. Set `AI_PRIMARY_PROVIDER=gemini` to select it directly, or set `AI_FALLBACK_PROVIDER=gemini` to explicitly allow fallback from Groq on eligible transient failures. Fallback is unset by default. The configured model IDs can be overridden with account-approved models. GPT-OSS 20B and 120B use low reasoning effort and omit reasoning text. Gemini 3.8 Flash uses low thinking. Other model IDs keep their provider defaults.

Timeouts, network failures, 5xx errors and rate limits may retry with jittered exponential backoff. `Retry-After` is honored if it fits the deadline. A configured fallback can take over on these failures within the same attempt budget. Refusals, authentication errors, invalid requests and malformed output are terminal. If the primary is unavailable in configuration, execution returns 503. SDK retries are absent. Usage and provider identity are recorded per attempt when available.

Source may be transmitted to external providers when execution is enabled. Source strings, comments and paths live in a separate user message and may contain prompt injection. The provider receives no tools, credentials from the environment, database access or unrelated conversation history. A deterministic pass redacts recognizable key formats, private key blocks, credential-bearing URLs and some literal assignments while preserving LF positions. Detection is best-effort and can miss custom, split or encoded secrets. LangSmith tracing for graph execution is disabled. Review output remains untrusted and may contain fragments of submitted source.

Google's unpaid services can use submitted content and responses for product improvement and human review. Paid service terms differ. Groq describes retention exceptions for reliability, abuse monitoring and features that require retention, plus account data controls. Check your plan and organization settings before sending real code. [Google Gemini API terms](https://aistudio.google.com/docs/terms) · [GroqCloud data policy](https://console.groq.com/docs/your-data)

## Validation, consolidation and persistence mapping

A provider draft may name only submitted UUIDs and exact revisions. Pydantic rejects unknown fields, unknown severities, oversized text and malformed JSON. Application validation rejects inconsistent line ranges and never fills missing locations. Invalid drafts fail that attempt as `MALFORMED_OUTPUT`. Findings that refer to recognized redacted regions are discarded. Every returned finding carries a service-assigned branch UUID and actual attempt number. The service accepts no model-assigned branch or review identifiers.

Consolidation merges identical normalized titles and explanations on the same file, version, category and line range. The SHA-256 fingerprint excludes provenance and severity. The highest-severity representation survives and all origins remain available. Distinct text on the same line remains distinct. Sorting uses severity from CRITICAL through INFO, then exact source coordinates and fingerprint. Semantically equivalent descriptions may remain separate.

- `AIReview` maps COMPLETED, PARTIAL and FAILED directly. TIMED_OUT maps to FAILED with `REVIEW_DEADLINE` or to PARTIAL when the worker elects to persist completed branches.
- `AgentRun` maps each attempted provider call to an attempt row. A timed-out attempt maps to FAILED with the symbolic failure code. A successful attempt with zero findings maps to COMPLETED. The worker owns durable IDs and maps each service branch ID plus attempt to its database row.
- `Finding` maps to the exact `AIReviewFile` identified by file ID and version. The worker can persist one row per originating successful attempt or choose one deterministic origin because the table has one `agentRunId`. Explanations contain evidence and remediation can contain illustrative test suggestions. The schema has no columns for fingerprints or provider usage.
- Pending and running are represented as lifecycle progress. External cancellation propagates to the caller, which can record CANCELLED.

## Progress and worker integration

`Workflow.execute(request, callback)` emits typed, synchronous lifecycle events during async execution. Keep callbacks fast and non-blocking. Each event carries the review and execution IDs and, when relevant, agent, service-assigned branch ID, attempt, finding count or symbolic failure. Events cover review start, branch start, retry, finding validation, branch completion or failure, consolidation and review completion or failure. Concurrent branch event order varies. HTTP currently returns the terminal result. The Phase 8 worker persists authoritative status using the terminal HTTP result. A future internal progress transport can bridge this event mechanism. The service performs no BullMQ work or Socket.IO publishing.

## Run, test and configure

```sh
cd apps/ai-service
uv sync --locked
uv run --locked python -m app
uv run --locked python -m pytest
uv run --locked ruff check app tests
uv run --locked ruff format --check app tests
uv run --locked mypy app tests
```

From the repository root, `pnpm test:ai` runs the same tests. They use injected providers and HTTP mock transports. For live use, create the ignored `apps/ai-service/.env` with permissions limited to your account. Copy only missing variable names from `.env.example`. Set `GEMINI_API_KEY` with `GEMINI_MODEL`, or `GROQ_API_KEY` with `GROQ_MODEL`, and set `AI_PRIMARY_PROVIDER` accordingly. Set `AI_INTERNAL_SECRET` to a generated high-entropy token with at least 32 bytes for HTTP use. Store the same credential in the worker’s ignored environment file. Set `AI_LIVE_ENABLED=true` only after confirming source transmission is acceptable. Startup and health need neither provider key.

For a synthetic live run, additionally set `AI_LIVE_TEST_ENABLED=true` and confirm the selected model has free quota in the provider console. Start with one agent and inspect the sanitized diagnostics before running the full graph.

```sh
uv run --locked python -m app.review.smoke groq --agent BUG_DETECTION --diagnose
uv run --locked python -m app.review.smoke gemini --agent BUG_DETECTION --diagnose
```

Each probe sends one generation request using a synthetic file. In diagnostic output, HTTP status, allowlisted error codes, finish reason, usage counts and bounded schema error locations describe the failure stage. The logs omit raw upstream errors, model reasoning, request bodies and validation inputs. `--baseline` with `--agent` and `--diagnose` restores the configured budgets and provider-default reasoning for comparisons and uses all synthetic files.

After a provider's single-agent check succeeds, use its full-graph command. Each graph makes at most four calls with no retries or fallback, up to 2,048 completion tokens and two findings per agent. The Gemini smoke attempt budget defaults to at least 30 seconds. HTTP execution continues to use its configured deadlines. Turn the smoke flag off after use.

```sh
uv run --locked python -m app.review.smoke groq --evaluate --diagnose
uv run --locked python -m app.review.smoke gemini --evaluate --diagnose
```

The fixtures cover a Python off-by-one error and adversarial comment, TypeScript input bounds and duplication, and a clean Go comparison. Evaluation matches expected agent and source line coverage, counts unmatched findings, and reports valid references, execution status, latency and available usage. A region match is a coarse signal rather than semantic correctness. The result includes the actual validated findings. These fixtures are a synthetic smoke check and provide no production accuracy estimate.

## Final live verification

Both runs used the small synthetic fixture set. Times are elapsed measurements from these runs. Expected-region matching checks agent identity and source-line coverage. It does not establish semantic accuracy, general detection accuracy, or production latency.

| Provider and model             | Full graph               |   Elapsed | Findings with valid references | Expected regions matched |
| ------------------------------ | ------------------------ | --------: | -----------------------------: | -----------------------: |
| Groq `openai/gpt-oss-20b`      | COMPLETED, 4 of 4 agents |  1,226 ms |                         7 of 7 |                   4 of 4 |
| Gemini `gemini-3.1-flash-lite` | PARTIAL, 3 of 4 agents   | 13,217 ms |                         6 of 6 |                   2 of 4 |

Groq returned HTTP 200 on all four first attempts. The run reported 3,153 input tokens and 1,548 completion tokens, including 430 reasoning tokens. Three findings did not match expected regions.

Gemini first completed a single-agent bug detection probe in 2,001 ms with one valid finding. In the full graph, security analysis received HTTP 503 `UNAVAILABLE` and the other three agents completed. The previously configured `gemini-3.8-flash` experienced generation timeouts.

Observed quality limitations include semantically duplicate findings with different wording, incorrect claims that `Array.from` throws for a `NaN` length, and incomplete specialization where agents reported issues outside their primary remit. Valid references confirm that a finding points to supplied source and revision coordinates. They do not verify the finding's claim.

## Background worker integration

The Phase 8 worker uses this endpoint and supplies optional `attemptLimit` and `outputTokenLimit` fields. These can only lower the service's configured limits. Attempt responses carry measured start and completion timestamps. See the [background worker guide](review-worker.md) for dispatch, fencing, persistence and progress limitations.

Phase 9 displays persisted review outcomes in the workspace. Lifecycle hints originate from committed PostgreSQL state. FastAPI continues to return terminal results to the worker, and agent cards derive their information from persisted attempts. See the [workspace guide](frontend.md#run-an-ai-review).
