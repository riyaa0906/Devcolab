# Application screenshot gallery

## Phase 5 browser captures

These images show the running DevColab application with synthetic accounts and source in an isolated PostgreSQL database. To reproduce them, start the local infrastructure and run `DEVCOLAB_SCREENSHOTS=1 pnpm test:e2e`.

- Public screens include [landing](landing.png), [login](login.png), and [registration](registration.png).
- Session screens include the [dashboard](dashboard.png), [session creation](create-session.png), and the [Monaco workspace](workspace.png).
- Review screens include [comments](inline-comments.png), [revision comparison](revision-comparison.png), [members](members.png), and [stored AI findings](ai-findings.png).
- Responsive and theme examples include [mobile workspace](mobile-workspace.png) and [light dashboard](light-dashboard.png).

## Phase 6 collaboration

Use `DEVCOLAB_REALTIME_SCREENSHOTS=1 pnpm test:e2e` to regenerate these captures with two authenticated Chromium contexts and synthetic data.

- [Online participants and remote selection](realtime-participants.png)
- [Propagated inline comment](realtime-comment.png)
- [Remote editing indicator](realtime-editing.png)
- [New server revision notification](realtime-new-revision.png)
- [Draft reconciliation](realtime-reconciliation.png)
- [Disconnected workspace with a preserved draft](realtime-disconnected.png)

## Phase 9 workspace AI reviews

These captures use real application state from isolated PostgreSQL, Redis, BullMQ and FastAPI with a deterministic provider. Use `PLAYWRIGHT_PRODUCTION=1 DEVCOLAB_REVIEW_SCREENSHOTS=1 pnpm test:e2e -g 'AI review '` after building to regenerate them.

- [Review configuration and unsaved-draft choices](review-configuration.png)
- [Accepted or running review](review-in-progress.png)
- [Completed review and agent attempts](review-completed.png)
- [Findings and severity filters](review-findings.png)
- [Monaco finding highlight](review-highlight.png)
- [Historical source after a newer save](review-historical.png)
- [Partial review result](review-partial.png)
- [Persisted history in light theme](review-light-history.png)

## Phase 10.1 live Groq review

One synthetic arithmetic example ran through all four agents in the application. These captures also show the stored result after refreshing the browser. [Live verification record](../review-worker.md#phase-101-browser-verification)

- [Completed live review](live-groq-review.png)
- [Severity-filtered live findings](live-groq-findings.png)
- [Monaco highlight on the historical source](live-groq-source.png)
