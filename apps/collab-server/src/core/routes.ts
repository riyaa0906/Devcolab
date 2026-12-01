import { reviewTelemetry } from "../reviews/telemetry.js";
import { reviewSettings } from "../reviews/settings.js";
import {
  reviewOptions,
  submission,
  submissionKey,
  submitReview,
} from "../reviews/submit.js";
import {
  committedEvent,
  notify,
  type Notifications,
} from "../realtime/events.js";
import express, { Router, type Request, type RequestHandler } from "express";
import type { Redis } from "ioredis";
import { forbidden, unauthorized } from "../auth/errors.js";
import type { ReviewPermission } from "../auth/authorization.js";
import { createLimiter } from "../auth/limiter.js";
import { requireAuth, requireCsrf } from "../auth/middleware.js";
import { createAuthService } from "../auth/service.js";
import type { AuthSettings } from "../auth/settings.js";
import { parseInput } from "../auth/validation.js";
import type { PrismaClient } from "../generated/prisma/client.js";
import { workspace, type Workspace } from "./access.js";
import * as comments from "./comments.js";
import { dashboard } from "./dashboard.js";
import * as files from "./files.js";
import * as history from "./history.js";
import * as sessions from "./sessions.js";
import type { CoreSettings } from "./settings.js";
import * as v from "./validation.js";

export function coreRoutes(
  db: PrismaClient,
  redis: Redis,
  auth: AuthSettings,
  key: Uint8Array,
  limits: CoreSettings,
  namespace: string,
  notifications?: Notifications,
) {
  const router = Router();
  const reviews = reviewSettings(process.env);
  const limit = createLimiter(redis, key, 60, namespace);
  const csrf = requireCsrf(auth);
  const sessionService = sessions.sessions(db, limits.sessions);
  const uid = (req: Request) => {
    if (!req.auth) throw unauthorized();
    return req.auth.userId;
  };
  router.use((req, res, next) => {
    if (req.method === "GET" || req.method === "HEAD") next();
    else csrf(req, res, next);
  });
  router.use(requireAuth(createAuthService(db, auth, key)));
  router.use(async (req, res, next) => {
    const reading = req.method === "GET" || req.method === "HEAD";
    await limit(
      req,
      res,
      reading ? "core-read" : "core-write",
      reading ? limits.reads : limits.writes,
      uid(req),
    );
    next();
  });
  router.use(express.json({ limit: limits.bytes * 6 + 8192 }));

  const scoped =
    (
      permission: ReviewPermission,
      mode: "read" | "write" | "lifecycle",
      operation: (scope: Workspace, req: Request) => Promise<unknown>,
      status = 200,
    ): RequestHandler =>
    async (req, res) => {
      const sessionId = v.id.safeParse(req.params.sessionId);
      if (!sessionId.success) throw forbidden();
      const value = await workspace(
        db,
        sessionId.data,
        uid(req),
        permission,
        mode,
        (scope) => operation(scope, req),
      );
      if (mode !== "read" && notifications) {
        const event = committedEvent(req, sessionId.data, uid(req), value);
        if (event) notify(() => notifications.workspace(event));
      }
      if (
        status === 202 &&
        value &&
        typeof value === "object" &&
        "reviewId" in value &&
        typeof value.reviewId === "string"
      ) {
        reviewTelemetry("review_accepted", { reviewId: value.reviewId });
      }
      if (status === 204) res.status(204).end();
      else res.status(status).json(value);
    };
  const read = (operation: Parameters<typeof scoped>[2]) =>
    scoped("read", "read", operation);
  const manage = (operation: Parameters<typeof scoped>[2], status?: number) =>
    scoped("manage", "write", operation, status);
  const edit = (operation: Parameters<typeof scoped>[2], status?: number) =>
    scoped("contribute", "write", operation, status);
  const page = (req: Request) => parseInput(v.paged, req.query);
  const file = (req: Request) => parseInput(v.id, req.params.fileId);
  const review = (req: Request) => parseInput(v.id, req.params.reviewId);
  const member = (req: Request) => parseInput(v.id, req.params.userId);
  const comment = (req: Request) => parseInput(v.id, req.params.commentId);

  router.get("/dashboard", async (req, res) => {
    res.json(await dashboard(db, uid(req)));
  });
  router.get("/sessions", async (req, res) => {
    res.json(
      await sessionService.list(
        uid(req),
        parseInput(v.sessionQuery, req.query),
      ),
    );
  });
  router.post("/sessions", async (req, res) => {
    res
      .status(201)
      .json(
        await sessionService.create(
          uid(req),
          parseInput(v.createSession, req.body),
        ),
      );
  });
  const s = "/sessions/:sessionId";
  router.get(s, read(sessions.sessionDetail));
  router.patch(
    s,
    manage((scope, req) =>
      sessions.updateSession(scope, parseInput(v.editSession, req.body)),
    ),
  );
  router.post(
    s + "/archive",
    scoped("manage", "lifecycle", (scope) => sessions.setArchived(scope, true)),
  );
  router.post(
    s + "/restore",
    scoped("manage", "lifecycle", (scope) =>
      sessions.setArchived(scope, false),
    ),
  );
  router.get(
    s + "/members",
    read((scope, req) => sessions.listMembers(scope, page(req))),
  );
  router.post(
    s + "/members",
    manage((scope, req) => {
      const { email, role } = parseInput(v.addMember, req.body);
      return sessions.addParticipant(scope, email, role, limits.members);
    }, 201),
  );
  router.patch(
    s + "/members/:userId",
    manage((scope, req) =>
      sessions.changeParticipant(
        scope,
        member(req),
        parseInput(v.memberRole, req.body).role,
      ),
    ),
  );
  router.delete(
    s + "/members/:userId",
    manage((scope, req) => sessions.changeParticipant(scope, member(req)), 204),
  );

  router.get(
    s + "/files",
    read((scope, req) => files.listFiles(scope, page(req))),
  );
  router.post(
    s + "/files",
    edit(
      (scope, req) =>
        files.addFile(scope, parseInput(v.createFile, req.body), limits),
      201,
    ),
  );
  const f = s + "/files/:fileId";
  router.get(
    f,
    read(async (scope, req) => ({
      ...(await files.getFile(scope, file(req))),
      currentRevision: await files.getRevision(scope, file(req)),
    })),
  );
  router.patch(
    f,
    edit((scope, req) => {
      const { expectedRevision, ...data } = parseInput(v.editFile, req.body);
      return files.changeFile(scope, file(req), expectedRevision, data, limits);
    }),
  );
  router.delete(
    f,
    edit(
      (scope, req) =>
        files.changeFile(
          scope,
          file(req),
          parseInput(v.removeFile, req.body).expectedRevision,
          null,
          limits,
        ),
      204,
    ),
  );
  router.get(
    f + "/revisions",
    read((scope, req) => files.listRevisions(scope, file(req), page(req))),
  );
  router.get(
    f + "/revisions/current",
    read((scope, req) => files.getRevision(scope, file(req))),
  );
  router.get(
    f + "/revisions/:version",
    read((scope, req) =>
      files.getRevision(
        scope,
        file(req),
        parseInput(v.queryVersion, req.params.version),
      ),
    ),
  );
  router.get(
    f + "/comments",
    read((scope, req) =>
      comments.listComments(
        scope,
        file(req),
        parseInput(v.commentsQuery, req.query),
      ),
    ),
  );
  router.post(
    f + "/comments",
    edit(
      (scope, req) =>
        comments.addComment(
          scope,
          file(req),
          parseInput(v.createComment, req.body),
          limits.comments,
        ),
      201,
    ),
  );
  router.patch(
    f + "/comments/:commentId",
    edit((scope, req) =>
      comments.changeComment(
        scope,
        file(req),
        comment(req),
        parseInput(v.editComment, req.body),
      ),
    ),
  );
  router.delete(
    f + "/comments/:commentId",
    edit(
      (scope, req) =>
        comments.changeComment(scope, file(req), comment(req), null),
      204,
    ),
  );

  router.get(
    s + "/review-options",
    scoped("contribute", "read", (scope) => reviewOptions(scope, reviews)),
  );
  router.post(
    s + "/reviews",
    edit(
      (scope, req) =>
        submitReview(
          scope,
          parseInput(submissionKey, req.get("Idempotency-Key")),
          parseInput(submission, req.body),
          reviews,
        ),
      202,
    ),
  );
  router.get(
    s + "/reviews",
    read((scope, req) => history.listReviews(scope, page(req))),
  );
  const r = s + "/reviews/:reviewId";
  router.get(
    r,
    read((scope, req) => history.reviewDetail(scope, review(req))),
  );
  router.get(
    r + "/agents",
    read((scope, req) => history.listAgents(scope, review(req), page(req))),
  );
  router.get(
    r + "/agents/:agentId",
    read((scope, req) =>
      history.agentDetail(
        scope,
        review(req),
        parseInput(v.id, req.params.agentId),
      ),
    ),
  );
  router.get(
    r + "/findings",
    read((scope, req) =>
      history.listFindings(
        scope,
        review(req),
        parseInput(v.findingQuery, req.query),
      ),
    ),
  );
  router.get(
    r + "/files",
    read((scope, req) =>
      history.listReviewedFiles(scope, review(req), page(req)),
    ),
  );
  router.get(
    r + "/files/:fileId",
    read((scope, req) => history.reviewedSource(scope, review(req), file(req))),
  );
  return router;
}
