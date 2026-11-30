# Core REST API

The development base URL is `http://127.0.0.1:4000/api`. Sign in through the [authentication API](authentication.md). Send cookies with `credentials: "include"`. Every POST, PATCH and DELETE requires a trusted browser Origin and `X-DevColab-CSRF: 1`. Send `Content-Type: application/json` with JSON. Source and comment content are plain text. Render them as text in clients.

The tables use `S` for a session UUID, `F` for a file UUID, `U` for a user UUID, `C` for a comment UUID, `R` for a review UUID, and `A` for an agent run UUID. Examples abbreviate response fields. Dates use ISO 8601 UTC. A paginated response looks like `{"items":[],"page":{"offset":0,"limit":25,"nextOffset":null}}`. List endpoints accept `offset` up to 10,000 and `limit` from 1 to 100. Each list has a stable tie-breaker. Inserts or deletions between page requests can shift offsets.

## Sessions and members

| Method and path              | Permission | Request example                                                | Success example                                                                     |
| ---------------------------- | ---------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| POST /sessions               | Signed in  | `{"title":"Parser review","description":"Check tokenization"}` | 201 `{"id":"S","title":"Parser review","status":"ACTIVE","ownerId":"U"}`            |
| GET /sessions                | Signed in  | `?search=parser&status=ACTIVE&sort=recent&limit=10`            | 200 page of session summaries                                                       |
| GET /sessions/S              | Read       | No body                                                        | 200 session summary with description and timestamps                                 |
| PATCH /sessions/S            | Owner      | `{"title":"Tokenizer review","description":null}`              | 200 updated session                                                                 |
| POST /sessions/S/archive     | Owner      | No body                                                        | 200 session with `status: "ARCHIVED"`                                               |
| POST /sessions/S/restore     | Owner      | No body                                                        | 200 session with `status: "ACTIVE"`                                                 |
| GET /sessions/S/members      | Read       | `?limit=10`                                                    | 200 page of `{"userId":"U","role":"VIEWER","user":{"displayName":"Demo Reviewer"}}` |
| POST /sessions/S/members     | Owner      | `{"email":"reviewer@example.invalid","role":"REVIEWER"}`       | 201 participant                                                                     |
| PATCH /sessions/S/members/U  | Owner      | `{"role":"VIEWER"}`                                            | 200 updated participant                                                             |
| DELETE /sessions/S/members/U | Owner      | No body                                                        | 204                                                                                 |

Session titles are 1–120 characters, and descriptions allow up to 2,000. Search is a case-insensitive literal title substring. Sort is `recent`, `oldest`, or `title`. The owner and the owner's membership are created in one transaction. Owner authority comes from `ownerId`, and the owner membership cannot be demoted or removed. Ownership transfer is unsupported.

Adding a member looks up one exact normalized email and excludes disabled-login seed accounts. Revocation immediately removes access to all content in that session for subsequent operations, while existing comment and AI review attribution persists. Re-adding the same user reactivates the membership row. The member endpoint does not return email addresses. Archived and closed sessions are readable, but metadata, membership, file and comment mutations require an active session. The owner can archive a closed session and can restore an archived session to active.

## Files, immutable revisions and comments

| Method and path                           | Permission                 | Request example                                                                              | Success example                                                                            |
| ----------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| GET /sessions/S/files                     | Read                       | `?limit=10`                                                                                  | 200 page of active files with current revision metadata                                    |
| POST /sessions/S/files                    | Contribute                 | `{"path":"src/main.ts","language":"typescript","source":"export {}"}`                        | 201 `{"id":"F","path":"src/main.ts","currentRevision":{"version":1,"source":"export {}"}}` |
| GET /sessions/S/files/F                   | Read                       | No body                                                                                      | 200 file metadata and current revision with source                                         |
| PATCH /sessions/S/files/F                 | Contribute                 | `{"expectedRevision":1,"path":"src/parser.ts","language":"typescript","source":"export {}"}` | 200 file with `currentRevision.version: 2`                                                 |
| DELETE /sessions/S/files/F                | Contribute                 | `{"expectedRevision":2}`                                                                     | 204, file removed from the active listing                                                  |
| GET /sessions/S/files/F/revisions         | Read                       | `?limit=10`                                                                                  | 200 page of newest-first revision metadata                                                 |
| GET /sessions/S/files/F/revisions/current | Read                       | No body                                                                                      | 200 revision with source                                                                   |
| GET /sessions/S/files/F/revisions/1       | Read                       | No body                                                                                      | 200 exact historical revision with source                                                  |
| GET /sessions/S/files/F/comments          | Read                       | `?version=1&resolved=false`                                                                  | 200 page of comments including `version`, line range and author                            |
| POST /sessions/S/files/F/comments         | Contribute                 | `{"version":1,"startLine":1,"endLine":1,"content":"Check the export"}`                       | 201 comment                                                                                |
| PATCH /sessions/S/files/F/comments/C      | Author or owner moderation | `{"content":"Check the public export"}` or `{"resolved":true}`                               | 200 updated comment                                                                        |
| DELETE /sessions/S/files/F/comments/C     | Author or owner            | No body                                                                                      | 204, comment hidden from listings                                                          |

Paths are case-sensitive, relative, portable ASCII paths up to 240 characters. Empty segments, traversal, reserved device names, trailing dots, backslashes and NUL are rejected. Archived paths remain reserved at their last name. Supported language identifiers are `plaintext, typescript, javascript, jsx, tsx, python, json, markdown, html, css, sql, bash, yaml, go, rust, java, c, cpp, csharp, ruby, php, xml, toml`. Source is stored as text with normalized LF newlines, never written to a filesystem path or executed.

Creating a file also creates revision 1. Real changes to source, path or language append an immutable revision in the same transaction. Identical updates leave the version unchanged. A file with a stale expected revision returns `409 REVISION_CONFLICT`. For the future editor, retain the loaded revision number and the local unsaved edit. On conflict, fetch the current revision and reconcile explicitly before resubmitting with the new version. Archived files are hidden from active listings and remain readable by ID with their history.

Comments require a one-based inclusive line range within an exact revision. An omitted end line means a single-line comment. Comments are limited to 4,000 characters and sorted by version descending, line ascending, then creation time and ID. Without a version filter the response includes multiple revisions. Editor clients should explicitly request the displayed revision by default. Authors can edit, resolve, reopen or remove their own comments while they have contribute permission. Owners may resolve, reopen or remove others' comments. Only the author can edit the content. Removed comments remain in storage with attribution and are excluded from API listings. Archived files are read-only, including comments.

## Read-only AI history and dashboard

| Method and path                    | Permission | Request example                                 | Success example                                                                                                                               |
| ---------------------------------- | ---------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| GET /sessions/S/reviews            | Read       | `?limit=10`                                     | 200 page of review summaries with status and timestamps                                                                                       |
| GET /sessions/S/reviews/R          | Read       | No body                                         | 200 review summary with severity and execution counts                                                                                         |
| GET /sessions/S/reviews/R/agents   | Read       | `?limit=10`                                     | 200 page of agent attempts with type, status and timestamps                                                                                   |
| GET /sessions/S/reviews/R/agents/A | Read       | No body                                         | 200 exact agent attempt                                                                                                                       |
| GET /sessions/S/reviews/R/findings | Read       | `?severity=MEDIUM&agent=BUG_DETECTION&fileId=F` | 200 page of findings including agent type and reviewed revision                                                                               |
| GET /sessions/S/reviews/R/files    | Read       | `?limit=10`                                     | 200 page of reviewed file IDs, versions, paths and languages                                                                                  |
| GET /sessions/S/reviews/R/files/F  | Read       | No body                                         | 200 `{"fileId":"F","revision":{"version":1,"path":"src/main.ts","source":"export {}"}}`                                                       |
| GET /dashboard                     | Signed in  | No body                                         | 200 `{"owned":1,"shared":1,"active":1,"archived":1,"closed":0,"files":2,"reviews":1,"openComments":3,"recentSessions":[],"recentReviews":[]}` |

Findings sort critical, high, medium, low, then info and ID. Review details return all severity and agent-status buckets, including zeros. The read APIs expose persisted status and omit internal failure codes and queue job identifiers. A finding's reviewed version comes from the immutable review snapshot even after the active file changes.

Dashboard counts span all accessible session states. `owned` counts sessions where the caller is the owner, and `shared` counts distinct sessions accessible through active membership where the caller is not the owner. `active`, `archived` and `closed` partition accessible sessions by state. `files` counts non-archived files, `reviews` counts persisted reviews, and `openComments` counts unresolved, undeleted comments across all revisions of non-archived files. Recent lists contain up to ten sessions by metadata update time and ten reviews by creation time.

## Permissions, errors and limits

| Operation                                                          | Owner | Reviewer | Viewer | Former member or non-member |
| ------------------------------------------------------------------ | ----- | -------- | ------ | --------------------------- |
| Read session, participants, files, revisions, comments and reviews | Yes   | Yes      | Yes    | No                          |
| Update session or manage participants                              | Yes   | No       | No     | No                          |
| Create, modify or archive a file                                   | Yes   | Yes      | No     | No                          |
| Create a comment or manage own comments                            | Yes   | Yes      | No     | No                          |
| Resolve, reopen or remove someone else's comment                   | Yes   | No       | No     | No                          |
| Archive or restore the session                                     | Yes   | No       | No     | No                          |

Errors use `{"error":{"code":"REVISION_CONFLICT","message":"File has changed since the expected revision"}}`. Expect 400 `INVALID_REQUEST`; 401 `UNAUTHORIZED`; 403 `FORBIDDEN` for inaccessible sessions, origin or permission failures; 404 `NOT_FOUND` for a missing child within an accessible session; 409 `CONFLICT`, `REVISION_CONFLICT`, `INVALID_LIFECYCLE` or `RESOURCE_LIMIT`; 413 `BODY_TOO_LARGE`; 429 `RATE_LIMITED`; and 503 `SERVICE_UNAVAILABLE`. Limits are configured in the root environment template. Defaults are 100 owned sessions, 50 active participants per session, 100 retained files per session including archived files, 128 KiB of UTF-8 source per revision, 500 revisions per file, and 1,000 retained comments per file. Redis limits are per authenticated user per minute, 240 reads and 90 writes. Redis failures fail closed. The JSON parser also caps request size with room for encoded source.

Every session-scoped operation locks the session row before checking current membership. Reads take a shared lock and writes an exclusive lock. If revocation wins the lock, the contributor's waiting write is forbidden. If the write wins, it may complete before revocation. Future write paths must follow this lock order. Database transaction conflicts are retried at most twice.

## Asynchronous review submission

`POST /api/sessions/:sessionId/reviews` accepts an explicit selection of active files with optional expected revisions and agent types. Contributor authorization, CSRF and write throttling apply. Send a stable `Idempotency-Key` for retries. HTTP 202 returns `{ reviewId, status }`, and existing review-history routes expose persisted outcomes and immutable reviewed sources. See the [worker guide](review-worker.md) for validation errors and examples of the request fields.

`GET /api/sessions/:sessionId/review-options` is contributor-scoped. It returns active candidates with saved revision numbers and byte counts plus the configured selection and budget limits. It does not return source text. Submission revalidates the selected files, revisions and current limits under the write lock. Review detail also includes the selected agent types for new reviews.
