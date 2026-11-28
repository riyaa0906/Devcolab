import type { Prisma } from "../generated/prisma/client.js";
import { missing, page, windowFor, type Workspace } from "./access.js";
import { revisionContent } from "./files.js";
import { severities, type PageInput } from "./validation.js";

export const reviewFields = {
  id: true,
  sessionId: true,
  status: true,
  createdAt: true,
  startedAt: true,
  completedAt: true,
} as const;

export async function listReviews(
  { tx, sessionId }: Workspace,
  input: PageInput,
) {
  return page(
    await tx.aIReview.findMany({
      where: { sessionId },
      select: reviewFields,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      ...windowFor(input),
    }),
    input,
  );
}

async function reviewIn({ tx, sessionId }: Workspace, reviewId: string) {
  const review = await tx.aIReview.findFirst({
    where: { id: reviewId, sessionId },
    select: reviewFields,
  });
  if (!review) throw missing();
  return review;
}

export async function reviewDetail(scope: Workspace, reviewId: string) {
  const review = await reviewIn(scope, reviewId);
  const findings = await scope.tx.finding.groupBy({
    by: ["severity"],
    where: { reviewId },
    _count: { _all: true },
  });
  const executions = await scope.tx.agentRun.groupBy({
    by: ["status"],
    where: { reviewId },
    _count: { _all: true },
  });
  return {
    ...review,
    findings: severities.map((severity) => ({
      severity,
      count:
        findings.find((item) => item.severity === severity)?._count._all ?? 0,
    })),
    executions: ["PENDING", "RUNNING", "COMPLETED", "FAILED", "CANCELLED"].map(
      (status) => ({
        status,
        count:
          executions.find((item) => item.status === status)?._count._all ?? 0,
      }),
    ),
  };
}

const agentFields = {
  id: true,
  type: true,
  attempt: true,
  status: true,
  startedAt: true,
  completedAt: true,
} as const;

export async function agentDetail(
  scope: Workspace,
  reviewId: string,
  agentId: string,
) {
  await reviewIn(scope, reviewId);
  const agent = await scope.tx.agentRun.findFirst({
    where: { id: agentId, reviewId },
    select: agentFields,
  });
  if (!agent) throw missing();
  return agent;
}

export async function listAgents(
  scope: Workspace,
  reviewId: string,
  input: PageInput,
) {
  await reviewIn(scope, reviewId);
  return page(
    await scope.tx.agentRun.findMany({
      where: { reviewId },
      select: {
        id: true,
        type: true,
        attempt: true,
        status: true,
        startedAt: true,
        completedAt: true,
      },
      orderBy: [{ type: "asc" }, { attempt: "asc" }, { id: "asc" }],
      ...windowFor(input),
    }),
    input,
  );
}

export async function listFindings(
  scope: Workspace,
  reviewId: string,
  input: PageInput & {
    severity?: Prisma.FindingWhereInput["severity"];
    agent?: Prisma.AgentRunWhereInput["type"];
    fileId?: string;
  },
) {
  await reviewIn(scope, reviewId);
  return page(
    await scope.tx.finding.findMany({
      where: {
        reviewId,
        severity: input.severity,
        fileId: input.fileId,
        agentRun: input.agent ? { type: input.agent } : undefined,
      },
      select: {
        id: true,
        fileId: true,
        category: true,
        severity: true,
        title: true,
        explanation: true,
        remediation: true,
        startLine: true,
        endLine: true,
        agentRun: { select: { id: true, type: true } },
        reviewedFile: { select: { version: true } },
      },
      orderBy: [{ severity: "asc" }, { id: "asc" }],
      ...windowFor(input),
    }),
    input,
  );
}

export async function listReviewedFiles(
  scope: Workspace,
  reviewId: string,
  input: PageInput,
) {
  await reviewIn(scope, reviewId);
  return page(
    await scope.tx.aIReviewFile.findMany({
      where: { reviewId, sessionId: scope.sessionId },
      select: {
        fileId: true,
        version: true,
        revision: { select: { path: true, language: true } },
      },
      orderBy: { fileId: "asc" },
      ...windowFor(input),
    }),
    input,
  );
}

export async function reviewedSource(
  scope: Workspace,
  reviewId: string,
  fileId: string,
) {
  await reviewIn(scope, reviewId);
  const result = await scope.tx.aIReviewFile.findFirst({
    where: { reviewId, fileId, sessionId: scope.sessionId },
    select: { fileId: true, revision: { select: revisionContent } },
  });
  if (!result) throw missing();
  return result;
}
