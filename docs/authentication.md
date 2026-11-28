# Authentication API

Base URL for development is `http://127.0.0.1:4000/api/auth`. The frontend origin is `http://127.0.0.1:3002`.

| Method and path  | Input                                   | Success                                                                     |
| ---------------- | --------------------------------------- | --------------------------------------------------------------------------- |
| POST /register   | JSON `email`, `displayName`, `password` | 201 with `{ "user": { "id", "email", "displayName" } }`. Log in separately. |
| POST /login      | JSON `email`, `password`                | 200 with the public profile and two auth cookies                            |
| POST /refresh    | Refresh cookie                          | 200 with the profile and replacement cookies                                |
| GET /me          | Access cookie                           | 200 with the public profile                                                 |
| POST /logout     | Access cookie or current refresh cookie | 204 and both cookies cleared. Safe to retry.                                |
| POST /logout-all | An active access cookie                 | 204, revokes sessions for the authenticated user, and clears both cookies   |

Errors use `{ "error": { "code": "...", "message": "..." } }`. Typical statuses are 400 for invalid input, 401 for invalid or expired credentials, 403 for an origin, CSRF, or permission failure, 409 for a duplicate registration, 413 for a body larger than 8 KiB, 429 for throttling, and 503 for unavailable authentication dependencies. Login returns the same 401 for an unknown account, incorrect password, or disabled account. Registration deliberately returns a conflict for duplicate email, which can reveal account existence at that endpoint. Its source limit bounds repeated checks.

## Browser flow

Use `fetch` with `credentials: "include"` for login, refresh, logout, and authenticated reads. Send `X-DevColab-CSRF: 1` on every state-changing auth request and `Content-Type: application/json` when sending JSON. The browser supplies the trusted `Origin` automatically. A request without a trusted Origin and the custom header is rejected. The non-simple header forces cross-origin browsers to preflight, while the server separately checks the Origin on the actual request. The header value is public and does not need browser storage. Allow only trusted frontend origins.

Use `127.0.0.1` for both origins locally. A different port gives a different origin, so CORS still applies. Mixing `localhost` and `127.0.0.1` changes the site and cookie host. In production, use same-site HTTPS frontend and API domains with the exact frontend origins configured. Cookies are host-only, HTTP-only, and SameSite=Strict. The access cookie has path `/`, and the refresh cookie has path `/api/auth`. HTTPS production forces Secure cookies. Keep credentials in browser cookies and serialize login, refresh, and logout operations.

On an authenticated 401, issue one refresh at a time, coordinating across concurrent callers and tabs. Retry the original request once after a successful refresh. If the refresh itself is unauthorized, fall back to login. An old refresh token receives 401 without clearing cookies or revoking the winner. If a refresh response is lost after its database update, another login may be needed. A stolen current refresh credential can still win the race. A previously used credential cannot recover or revoke the replacement.

## Passwords and sessions

Email is trimmed and lowercased. Display names are trimmed and limited to 80 characters. Passwords require 15 Unicode code points and at most 1,024 UTF-8 bytes, with no composition rules. Argon2id uses 19 MiB of memory, two iterations, and one lane. This sets a baseline work factor while keeping per-request memory bounded. Unknown and seed-disabled accounts perform a dummy verification to reduce timing differences. First use also generates the dummy hash. [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)

The access JWT accepts only HS256 and requires issuer, audience, subject, session ID, issued-at, and expiry claims. The default lifetime is 15 minutes, capped by the absolute session expiry. PostgreSQL checks the session on every protected request, so revocation applies immediately to subsequent requests. Refresh credentials contain a session identifier and 32 random bytes. Only a SHA-256 hex digest is stored. Rotation compares and replaces the digest inside a single database update and preserves the original seven-day default expiry.

The additive auth migration creates `AuthSession` with a UUID primary key, user foreign key, refresh digest, and creation, expiration, rotation, and revocation timestamps. It indexes expiry and user/revocation queries. Deleting an otherwise deletable user cascades to that user's authentication sessions, while existing review-history restrictions continue to apply. No user or historical review rows are rewritten. Expired and revoked session retention and cleanup can be configured in a later operational phase.

## Authorization and throttling

| Identity in the requested review session    | Read | Contribute | Manage |
| ------------------------------------------- | ---- | ---------- | ------ |
| Owner identified by `ReviewSession.ownerId` | Yes  | Yes        | Yes    |
| Reviewer membership                         | Yes  | Yes        | No     |
| Viewer membership                           | Yes  | No         | No     |
| Authenticated non-member                    | No   | No         | No     |

The reusable middleware queries the requested session and the authenticated user's membership. Missing sessions and insufficient permissions share a 403 response. Unauthenticated requests receive 401. Future resource endpoints must scope file and comment operations to the authorized review session and enforce owner membership, lifecycle rules, and transaction-level authorization when modifying data.

Redis atomically increments fixed-window counters under the DevColab auth prefix. Defaults are 8 registrations per source, 30 logins per source, 10 login attempts per normalized email, and 60 per source for each session operation in a 900-second window. Account and source identifiers are keyed digests, and account counting applies equally to existing and unknown emails. Exceeded limits return `Retry-After`. Auth mutations fail closed when Redis is unavailable. Fixed windows can permit bursts at window boundaries, and account limits can temporarily throttle a targeted user.

Express uses the direct socket address and does not trust forwarded headers. Behind a reverse proxy, requests may share its address until deployment config explicitly trusts only the known proxy hops or addresses and the proxy strips incoming forwarding headers. Use rate limiting at the edge as well for production capacity protection.

## Verification

Run `pnpm test:auth:unit` for password, JWT, refresh format, and configuration tests. With local Compose infrastructure running, `pnpm test:auth` creates a uniquely named test database, applies existing migrations, runs Supertest against real Express, PostgreSQL, and Redis, deletes only test-prefixed Redis keys, and drops that exact database. Test-only authorization routes are mounted only in the test process. Generated test credentials are never written to the development database.

The Phase 5 browser client uses Web Locks to coordinate renewal across tabs and BroadcastChannel to announce login and logout. It rechecks `/auth/me` inside the lock before consuming the refresh cookie. See the [frontend guide](frontend.md) for fallbacks and cache behavior.

Socket.IO uses the same access cookie and session verifier. Long-lived connections expire with the JWT and are checked periodically for external revocation. HTTP logout also invalidates affected sockets across instances. Reconnects obtain renewed cookies through the existing HTTP flow. See [real-time collaboration](realtime.md).
