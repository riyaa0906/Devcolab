# DevColab frontend

Run the three services from the repository root using the ignored local configuration.

```sh
pnpm install --frozen-lockfile
uv sync --project apps/ai-service --locked
pnpm infra:up
pnpm db:generate
pnpm db:deploy
pnpm dev
```

Open `http://127.0.0.1:3002`. `NEXT_PUBLIC_COLLAB_ORIGIN` defaults to `http://127.0.0.1:4000` and must be a complete HTTP or HTTPS origin. Configure it in `apps/web/.env` or the build environment. The backend must explicitly allow the frontend origin. Keep both local hosts on 127.0.0.1.

## Routes and data

The App Router serves the landing page at `/`, auth forms at `/login` and `/register`, the authenticated dashboard at `/dashboard`, and the workspace at `/sessions/[sessionId]`. The browser sends credentials and lets the browser supply Origin. Mutations include the CSRF header. The API client handles 204 responses, supports cancellation, and normalizes errors. Queries retry a transient 503 at most once. Mutations have no automatic network retries. A single eligible 401 replay happens only after the authentication check or refresh succeeds.

TanStack Query stores server data in memory. Successful writes invalidate their related queries. Login, logout, and account changes clear the query cache and invalidate in-flight API results from the previous account. The protected shell redirects unsigned users and supports retrying a failed session check. Local storage holds only the optional theme preference. HTTP-only cookies hold credentials.

### Refresh coordination

One refresh operation is shared within a tab. Web Locks serialize refresh and sign-in/sign-out requests across tabs. After taking the lock, the browser first calls `/auth/me` so another tab's successful refresh can satisfy waiting requests without another rotation. BroadcastChannel messages carry only login or logout events. Browsers without Web Locks retain tab-local serialization. In that fallback, a cross-tab refresh collision can require signing in again. Without BroadcastChannel, another tab observes the new cookie state on reload or its next protected request.

## Workspace

The desktop workspace uses resizable explorer, editor and review panels. Smaller viewports switch between Files, Editor and Details. Theme tokens support dark and light modes. Accessible dialog primitives provide focus trapping and Escape handling.

The editor and diff components load client-side. The build copies Monaco's pinned browser distribution to ignored local public assets with license notices. The same-origin loader resolves language modules and workers from that distribution. Open documents have stable model paths and use Monaco's view-state management. The wrapper disposes inactive models with its lifecycle. Source is data only.

A save sends the base revision number. While the request is in flight, the UI keeps edits made afterward. When the API reports a conflict, the UI fetches the latest source, displays a diff, and retains the draft. Copy or export it, or explicitly accept the newer base and edit before saving again. Historical revisions and inactive workspaces are read-only. Closing a dirty tab or following a workspace link prompts before discarding. Drafts are held in memory.

Comments are queried for the exact displayed revision. The editor suppresses stale decorations and new anchors while the current draft differs from persisted content. Owners may moderate; authors may edit their own content. Findings open the exact snapshot read from the review history API. New review execution and live collaboration have no active controls.

## Tests and screenshots

```sh
pnpm test:web
pnpm exec playwright install chromium
pnpm test:e2e
pnpm build
PLAYWRIGHT_PRODUCTION=1 pnpm test:e2e
```

The browser runner applies migrations to a randomly named local database, seeds synthetic review history, starts Express and Next.js on the DevColab ports, and removes the test database and its namespaced Redis keys. Keep ports 3002 and 4000 free. Test results are ignored. Set `DEVCOLAB_SCREENSHOTS=1` for the documented demonstration captures in `docs/screenshots/`. Use synthetic accounts and source only. Chromium is the configured engine.

Drafts are also retained in the current account's in-memory query cache for short client-side back navigation. A full reload or account change clears them. Firefox and WebKit are outside the current browser verification matrix.

## Live workspace

The workspace shows authorized online participants, saved-revision cursors, editing indicators and connection status. On reconnect it reconciles the current REST state without dropping unsaved drafts. See the [real-time guide](realtime.md) for test commands and cross-instance delivery guarantees.

## Run an AI review

Start the collaboration API, AI service and review worker as described in the [worker guide](review-worker.md). Owners and active reviewers can open **Run AI Review**, choose active files and select agents. The dialog displays the saved revision and estimated limits. **Review saved revisions** leaves drafts alone. **Save and review** first tries to save selected dirty tabs with optimistic revision checks. A conflict preserves the local draft and stops review submission. The server checks the displayed expected revisions again when it accepts the review.

An ambiguous submission can be retried with the same file revisions and agents. The tab retains its request key in session storage until acceptance. The selected review is recorded in the workspace URL for refresh and sharing with authorized members. Socket.IO hints invalidate review queries. A visible history panel refreshes periodically, and the detail query polls while a review is queued or running.

Agent cards show recorded attempts, including provider, model, duration and sanitized failure where available. While a review is active, the worker exposes review-level state and the cards wait for recorded results. Findings can be filtered by severity, agent and file. Selecting a source link opens the exact reviewed version in read-only Monaco and highlights its line range. The current editable tab and its draft remain available.

Run `pnpm test:e2e -g 'AI review '` with DevColab PostgreSQL, Redis and the locked Python environment. It starts a local deterministic FastAPI fixture and a test-scoped worker. Use `pnpm build` and `PLAYWRIGHT_PRODUCTION=1` for the production browser scenarios. The fixture does not call external providers.
