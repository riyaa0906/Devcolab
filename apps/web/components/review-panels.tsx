"use client";

import type {
  AgentExecution,
  InlineComment,
  Page,
  Participant,
  ParticipantRole,
  ReviewDetail,
  ReviewFinding,
  ReviewedFile,
  ReviewSummary,
} from "@devcolab/shared-types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  agentLabels,
  inProgress,
  reviewAgents,
  reviewMessage,
} from "../lib/ai-review";
import { queryString } from "../lib/api";
import { useAuth } from "../lib/auth";
import type { Lines } from "./code-editor";
import { date, Empty, ErrorState, Loading, Modal, Pager, Status } from "./ui";

export function Members({
  base,
  ownerId,
  manageable,
  open,
  onOpenChange,
}: {
  base: string;
  ownerId: string;
  manageable: boolean;
  open: boolean;
  onOpenChange(value: boolean): void;
}) {
  const auth = useAuth(),
    cache = useQueryClient();
  const [offset, setOffset] = useState(0),
    [remove, setRemove] = useState<Participant | null>(null);
  const list = useQuery({
    queryKey: [base, "members", offset],
    queryFn: ({ signal }) =>
      auth.api<Page<Participant>>(`${base}/members?offset=${offset}`, {
        signal,
      }),
    enabled: open,
  });
  const change = useMutation({
    mutationFn: ({
      id,
      method,
      body,
    }: {
      id?: string;
      method: string;
      body?: object;
    }) =>
      auth.api<Participant | void>(`${base}/members${id ? "/" + id : ""}`, {
        method,
        body: body ? JSON.stringify(body) : undefined,
      }),
    onSuccess: () => {
      setRemove(null);
      void cache.invalidateQueries({ queryKey: [base, "members"] });
      toast.success("Membership updated");
    },
  });
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    change.mutate({
      method: "POST",
      body: { email: data.get("email"), role: data.get("role") },
    });
  }
  return (
    <Modal title="Session members" open={open} onOpenChange={onOpenChange}>
      {list.isPending ? (
        <Loading />
      ) : list.error ? (
        <ErrorState error={list.error} retry={() => void list.refetch()} />
      ) : (
        <>
          {list.data.items.map((member) => (
            <div className="row" key={member.userId}>
              <strong>{member.user.displayName}</strong>
              {member.userId === ownerId ? (
                <Status value="Owner" />
              ) : manageable ? (
                <div className="actions">
                  <select
                    aria-label={`Role for ${member.user.displayName}`}
                    disabled={change.isPending}
                    value={member.role}
                    onChange={(e) =>
                      change.mutate({
                        id: member.userId,
                        method: "PATCH",
                        body: { role: e.target.value as ParticipantRole },
                      })
                    }
                  >
                    <option>REVIEWER</option>
                    <option>VIEWER</option>
                  </select>
                  <button
                    disabled={change.isPending}
                    onClick={() => setRemove(member)}
                  >
                    Remove
                  </button>
                </div>
              ) : (
                <Status value={member.role} />
              )}
            </div>
          ))}
          <Pager
            offset={offset}
            next={list.data.page.nextOffset}
            move={setOffset}
          />
        </>
      )}
      {remove && (
        <div className="notice">
          Remove {remove.user.displayName} from this session?
          <div className="actions">
            <button onClick={() => setRemove(null)}>Cancel</button>
            <button
              disabled={change.isPending}
              onClick={() =>
                change.mutate({ id: remove.userId, method: "DELETE" })
              }
            >
              Confirm removal
            </button>
          </div>
        </div>
      )}
      {manageable && (
        <form onSubmit={add}>
          <label>
            Member email
            <input
              name="email"
              type="email"
              required
              placeholder="reviewer@example.invalid"
            />
          </label>
          <label>
            Role
            <select name="role">
              <option>REVIEWER</option>
              <option>VIEWER</option>
            </select>
          </label>
          <button className="primary" disabled={change.isPending}>
            Add member
          </button>
        </form>
      )}
      {change.error && <ErrorState error={change.error} />}
    </Modal>
  );
}

export function Comments({
  base,
  version,
  lines,
  canAdd,
  canEdit,
  owner,
  dirty,
  onJump,
}: {
  base: string;
  version: number;
  lines: Lines;
  canAdd: boolean;
  canEdit: boolean;
  owner: boolean;
  dirty: boolean;
  onJump(lines: Lines): void;
}) {
  const auth = useAuth(),
    cache = useQueryClient();
  const [resolved, setResolved] = useState(""),
    [offset, setOffset] = useState(0),
    [text, setText] = useState(""),
    [editing, setEditing] = useState<InlineComment | null>(null),
    [deleting, setDeleting] = useState<InlineComment | null>(null);
  const list = useQuery({
    queryKey: [base, "comments", version, resolved, offset],
    queryFn: ({ signal }) =>
      auth.api<Page<InlineComment>>(
        `${base}/comments${queryString({ version, resolved, offset })}`,
        { signal },
      ),
  });
  const change = useMutation({
    mutationFn: ({
      id,
      method,
      body,
    }: {
      id?: string;
      method: string;
      body?: object;
    }) =>
      auth.api<InlineComment | void>(`${base}/comments${id ? "/" + id : ""}`, {
        method,
        body: body ? JSON.stringify(body) : undefined,
      }),
    onSuccess: () => {
      setEditing(null);
      setDeleting(null);
      setText("");
      void cache.invalidateQueries({ queryKey: [base, "comments"] });
      void cache.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success("Discussion updated");
    },
  });
  return (
    <div className="panel-content">
      <h3>Comments · revision {version}</h3>
      <label>
        Resolution
        <select
          value={resolved}
          onChange={(e) => {
            setResolved(e.target.value);
            setOffset(0);
          }}
        >
          <option value="">All comments</option>
          <option value="false">Open</option>
          <option value="true">Resolved</option>
        </select>
      </label>
      {dirty && (
        <p className="muted">
          Save or reconcile edits before commenting or jumping to persisted
          lines.
        </p>
      )}
      {list.isPending ? (
        <Loading />
      ) : list.error ? (
        <ErrorState error={list.error} retry={() => void list.refetch()} />
      ) : (
        <>
          {list.data.items.length === 0 && (
            <Empty>No comments on this revision.</Empty>
          )}
          {list.data.items.map((item) => {
            const author = item.authorId === auth.user?.id;
            return (
              <article className="discussion" key={item.id}>
                <div className="section-title">
                  <strong>{item.author.user.displayName}</strong>
                  <span className="muted">{date(item.createdAt)}</span>
                </div>
                <button
                  className="link-button"
                  disabled={dirty}
                  onClick={() => onJump(item)}
                >
                  Lines {item.startLine}–{item.endLine}
                </button>
                <p className="plain">{item.content}</p>
                <div className="actions">
                  {item.resolved && <Status value="Resolved" />}
                  {canEdit && author && (
                    <button
                      disabled={change.isPending}
                      onClick={() => setEditing(item)}
                    >
                      Edit
                    </button>
                  )}
                  {canEdit && (author || owner) && (
                    <>
                      <button
                        disabled={change.isPending}
                        onClick={() =>
                          change.mutate({
                            id: item.id,
                            method: "PATCH",
                            body: { resolved: !item.resolved },
                          })
                        }
                      >
                        {item.resolved ? "Reopen" : "Resolve"}
                      </button>
                      <button
                        disabled={change.isPending}
                        onClick={() => setDeleting(item)}
                      >
                        Delete
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
          <Pager
            offset={offset}
            next={list.data.page.nextOffset}
            move={setOffset}
          />
        </>
      )}
      {canAdd && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim())
              change.mutate({
                method: "POST",
                body: { version, ...lines, content: text },
              });
          }}
        >
          <label>
            Comment on lines {lines.startLine}–{lines.endLine}
            <textarea
              aria-label="Comment text"
              required
              maxLength={4000}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <button className="primary" disabled={change.isPending}>
            Add comment
          </button>
        </form>
      )}
      {change.error && <ErrorState error={change.error} />}
      <Modal
        title="Edit comment"
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
      >
        {editing && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const values = new FormData(e.currentTarget);
              change.mutate({
                id: editing.id,
                method: "PATCH",
                body: { content: values.get("content") },
              });
            }}
          >
            <label>
              Comment text
              <textarea
                name="content"
                defaultValue={editing.content}
                required
                maxLength={4000}
              />
            </label>
            <button className="primary" disabled={change.isPending}>
              Save comment
            </button>
          </form>
        )}
        {change.error && <ErrorState error={change.error} />}
      </Modal>
      <Modal
        title="Delete comment?"
        description="The comment will be removed from the discussion."
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        {deleting && (
          <button
            disabled={change.isPending}
            onClick={() => change.mutate({ id: deleting.id, method: "DELETE" })}
          >
            Confirm deletion
          </button>
        )}
      </Modal>
    </div>
  );
}

const severityValues = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"];
export function Reviews({
  base,
  selected,
  select,
  openFinding,
}: {
  base: string;
  selected: string;
  select(reviewId: string): void;
  openFinding(reviewId: string, finding: ReviewFinding): void;
}) {
  const auth = useAuth();
  const [reviewOffset, setReviewOffset] = useState(0);
  const reviews = useQuery({
    queryKey: [base, "reviews", reviewOffset],
    queryFn: ({ signal }) =>
      auth.api<Page<ReviewSummary>>(`${base}/reviews?offset=${reviewOffset}`, {
        signal,
      }),
    refetchInterval: 12000,
  });
  const current = selected || reviews.data?.items[0]?.id;
  if (reviews.isPending) return <Loading label="Loading review history…" />;
  if (reviews.error)
    return (
      <ErrorState error={reviews.error} retry={() => void reviews.refetch()} />
    );
  if (!current) return <Empty>No AI reviews yet.</Empty>;
  return (
    <div className="panel-content">
      <h3>Review history</h3>
      <label>
        Stored review
        <select
          value={current}
          onChange={(event) => select(event.target.value)}
        >
          {!reviews.data.items.some((review) => review.id === current) && (
            <option value={current}>Selected review</option>
          )}
          {reviews.data.items.map((review) => (
            <option key={review.id} value={review.id}>
              {date(review.createdAt)} · {review.status}
            </option>
          ))}
        </select>
      </label>
      <Pager
        offset={reviewOffset}
        next={reviews.data.page.nextOffset}
        move={(value) => {
          select("");
          setReviewOffset(value);
        }}
      />
      <ReviewResult
        key={current}
        path={`${base}/reviews/${current}`}
        openFinding={(item) => openFinding(current, item)}
      />
    </div>
  );
}

function ReviewResult({
  path,
  openFinding,
}: {
  path: string;
  openFinding(finding: ReviewFinding): void;
}) {
  const auth = useAuth();
  const [severity, setSeverity] = useState("");
  const [agent, setAgent] = useState("");
  const [fileId, setFile] = useState("");
  const [offset, setOffset] = useState(0);
  const detail = useQuery({
    queryKey: [path],
    queryFn: ({ signal }) => auth.api<ReviewDetail>(path, { signal }),
    refetchInterval: (query) =>
      inProgress(query.state.data?.status) ? 5000 : false,
  });
  const terminal = !!detail.data && !inProgress(detail.data.status);
  const agents = useQuery({
    queryKey: [path, "agents"],
    enabled: terminal,
    queryFn: ({ signal }) =>
      auth.api<Page<AgentExecution>>(`${path}/agents?limit=100`, { signal }),
  });
  const files = useQuery({
    queryKey: [path, "files"],
    enabled: terminal,
    queryFn: async ({ signal }) => {
      const results: ReviewedFile[] = [];
      let next: number | null = 0;
      while (next !== null) {
        const page: Page<ReviewedFile> = await auth.api(
          `${path}/files?limit=100&offset=${next}`,
          { signal },
        );
        results.push(...page.items);
        next = page.page.nextOffset;
      }
      return results;
    },
  });
  const findings = useQuery({
    queryKey: [path, "findings", severity, agent, fileId, offset],
    enabled: terminal,
    queryFn: ({ signal }) =>
      auth.api<Page<ReviewFinding>>(
        `${path}/findings${queryString({ severity, agent, fileId, offset })}`,
        { signal },
      ),
  });
  if (detail.isPending) return <Loading label="Loading review status…" />;
  if (detail.error)
    return (
      <ErrorState error={detail.error} retry={() => void detail.refetch()} />
    );
  const review = detail.data;
  const total = review.findings.reduce((sum, item) => sum + item.count, 0);
  return (
    <>
      <section aria-label="Review status" className="review-status">
        <Status value={review.status} />
        <p aria-live="polite">
          {reviewMessage(review.status, review.progress, review.failure)}
        </p>
        {terminal && (
          <p>
            {total} {total === 1 ? "finding" : "findings"}
          </p>
        )}
        {terminal && (
          <div className="tags">
            {review.findings.map((item) => (
              <span key={item.severity}>
                <Status value={item.severity} />
                {item.count}
              </span>
            ))}
          </div>
        )}
      </section>
      <section aria-label="Agent executions" className="stack">
        <h3>Agent executions</h3>
        {agents.error && (
          <ErrorState
            error={agents.error}
            retry={() => void agents.refetch()}
          />
        )}
        {terminal && agents.isPending && <Loading />}
        {(!terminal || agents.data) &&
          reviewAgents.map((type) => {
            const attempts =
              agents.data?.items.filter((entry) => entry.type === type) ?? [];
            const selected = review.selectedAgents?.length
              ? review.selectedAgents.includes(type)
              : attempts.length > 0;
            const last = attempts.at(-1);
            return (
              <div className="review-agent" key={type}>
                <div className="row">
                  <strong>{agentLabels[type]}</strong>
                  <Status
                    value={
                      last
                        ? last.failure === "TIMEOUT" ||
                          last.failure === "REVIEW_DEADLINE"
                          ? "TIMED_OUT"
                          : last.status
                        : !selected
                          ? "NOT_SELECTED"
                          : terminal
                            ? "NO_RECORDED_ATTEMPT"
                            : "WAITING_FOR_RESULTS"
                    }
                  />
                </div>
                {attempts.map((attempt) => (
                  <small key={attempt.id} className="review-attempt">
                    Attempt {attempt.attempt} · {attempt.status.toLowerCase()}
                    {attempt.durationMs != null &&
                      ` · ${attempt.durationMs} ms`}
                    {attempt.provider &&
                      ` · ${attempt.provider} / ${attempt.model}`}
                    {attempt.failure &&
                      ` · ${attempt.failure.toLowerCase().replaceAll("_", " ")}`}
                  </small>
                ))}
              </div>
            );
          })}
      </section>
      {terminal && (
        <>
          <h3>Findings</h3>
          {total > 0 && (
            <div className="stack">
              <label>
                Severity
                <select
                  value={severity}
                  onChange={(event) => {
                    setSeverity(event.target.value);
                    setOffset(0);
                  }}
                >
                  <option value="">All severities</option>
                  {severityValues.map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
              <label>
                Agent type
                <select
                  value={agent}
                  onChange={(event) => {
                    setAgent(event.target.value);
                    setOffset(0);
                  }}
                >
                  <option value="">All agents</option>
                  {reviewAgents.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Reviewed file
                <select
                  value={fileId}
                  onChange={(event) => {
                    setFile(event.target.value);
                    setOffset(0);
                  }}
                >
                  <option value="">All files</option>
                  {files.data?.map((file) => (
                    <option key={file.fileId} value={file.fileId}>
                      {file.revision.path}
                    </option>
                  ))}
                </select>
              </label>
              {files.error && (
                <ErrorState
                  error={files.error}
                  retry={() => void files.refetch()}
                />
              )}
            </div>
          )}
          {findings.error ? (
            <ErrorState
              error={findings.error}
              retry={() => void findings.refetch()}
            />
          ) : findings.isPending ? (
            <Loading />
          ) : (
            <>
              {!findings.data.items.length && (
                <Empty>
                  {total
                    ? "No findings match the selected filters."
                    : review.status === "COMPLETED"
                      ? "Review completed with no findings."
                      : "No findings are available for this review."}
                </Empty>
              )}
              {findings.data.items.map((item) => (
                <article className="discussion" key={item.id}>
                  <div className="tags">
                    <Status value={item.severity} />
                    <span>{item.category}</span>
                  </div>
                  <h3>{item.title}</h3>
                  <small>
                    {
                      files.data?.find((file) => file.fileId === item.fileId)
                        ?.revision.path
                    }
                    {files.data?.some((file) => file.fileId === item.fileId) &&
                      " · "}
                    {[
                      ...new Set(
                        item.provenance?.map((x) => x.agent) ?? [
                          item.agentRun.type,
                        ],
                      ),
                    ]
                      .map((type) => agentLabels[type])
                      .join(", ")}
                  </small>
                  <p className="plain">{item.explanation}</p>
                  {item.remediation && (
                    <>
                      <p className="plain muted">{item.remediation}</p>
                      <button
                        onClick={() =>
                          void navigator.clipboard
                            .writeText(item.remediation!)
                            .then(
                              () => toast.success("Remediation copied"),
                              () => toast.error("Could not copy remediation"),
                            )
                        }
                      >
                        Copy remediation
                      </button>
                    </>
                  )}
                  <button
                    className="link-button"
                    onClick={() => openFinding(item)}
                  >
                    Revision {item.reviewedFile.version} · lines{" "}
                    {item.startLine}–{item.endLine}
                  </button>
                </article>
              ))}
              {total > 0 && (
                <Pager
                  offset={offset}
                  next={findings.data.page.nextOffset}
                  move={setOffset}
                />
              )}
            </>
          )}
        </>
      )}
    </>
  );
}
