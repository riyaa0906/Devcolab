"use client";
import type {
  Dashboard as Data,
  Page,
  SessionSummary,
} from "@devcolab/shared-types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  FileCode,
  GitPullRequest,
  MessageSquare,
  Plus,
  Search,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useDeferredValue, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { queryString } from "../lib/api";
import { useAuth } from "../lib/auth";
import { date, Empty, ErrorState, Loading, Modal, Pager, Status } from "./ui";

export function SessionForm({
  session,
  save,
  pending,
  error,
}: {
  session?: SessionSummary;
  save(title: string, description: string | null): void;
  pending: boolean;
  error: unknown;
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const title = String(form.get("title")).trim();
    if (title) save(title, String(form.get("description")).trim() || null);
  }
  return (
    <form onSubmit={submit}>
      <label>
        Title
        <input
          name="title"
          required
          maxLength={120}
          defaultValue={session?.title}
        />
      </label>
      <label>
        Description
        <textarea
          name="description"
          maxLength={2000}
          defaultValue={session?.description ?? ""}
        />
      </label>
      {Boolean(error) && <ErrorState error={error} />}
      <button className="primary" disabled={pending}>
        {pending ? "Saving…" : session ? "Save session" : "Create session"}
      </button>
    </form>
  );
}

const metrics: {
  name: string;
  key:
    | "owned"
    | "shared"
    | "active"
    | "closed"
    | "archived"
    | "files"
    | "reviews"
    | "openComments";
}[] = [
  { name: "Owned sessions", key: "owned" },
  { name: "Shared sessions", key: "shared" },
  { name: "Active sessions", key: "active" },
  { name: "Closed sessions", key: "closed" },
  { name: "Archived sessions", key: "archived" },
  { name: "Active files", key: "files" },
  { name: "Stored AI reviews", key: "reviews" },
  { name: "Unresolved comments", key: "openComments" },
];

export function DashboardMetrics({ data }: { data: Data }) {
  return (
    <section aria-label="Workspace totals" className="metrics">
      {metrics.map(({ name, key }) => (
        <article className="metric" key={key}>
          <span>{name}</span>
          <strong>{data[key]}</strong>
        </article>
      ))}
    </section>
  );
}

export function Dashboard() {
  const auth = useAuth(),
    cache = useQueryClient(),
    router = useRouter();
  const [search, setSearch] = useState(""),
    [status, setStatus] = useState(""),
    [scope, setScope] = useState("all"),
    [offset, setOffset] = useState(0),
    [open, setOpen] = useState(false);
  const term = useDeferredValue(search.trim());
  const dash = useQuery({
    queryKey: ["dashboard"],
    queryFn: ({ signal }) => auth.api<Data>("/dashboard", { signal }),
  });
  const sessions = useQuery({
    queryKey: ["sessions", term, status, scope, offset],
    queryFn: async ({ signal }) => {
      const input = { search: term, status };
      if (scope === "all")
        return auth.api<Page<SessionSummary>>(
          `/sessions${queryString({ ...input, offset })}`,
          { signal },
        );
      const matches: SessionSummary[] = [];
      let cursor: number | null = 0;
      while (cursor !== null && matches.length <= offset + 25) {
        const result: Page<SessionSummary> = await auth.api(
          `/sessions${queryString({ ...input, offset: cursor, limit: 100 })}`,
          { signal },
        );
        matches.push(
          ...result.items.filter(
            (s) => (s.ownerId === auth.user?.id) === (scope === "owned"),
          ),
        );
        cursor = result.page.nextOffset;
      }
      return {
        items: matches.slice(offset, offset + 25),
        page: {
          offset,
          limit: 25,
          nextOffset: matches.length > offset + 25 ? offset + 25 : null,
        },
      };
    },
  });
  const create = useMutation({
    mutationFn: (input: { title: string; description: string | null }) =>
      auth.api<SessionSummary>("/sessions", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: async (session) => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["sessions"] }),
        cache.invalidateQueries({ queryKey: ["dashboard"] }),
      ]);
      toast.success("Session created");
      router.push(`/sessions/${session.id}`);
    },
  });
  return (
    <div className="dashboard">
      <div className="dashboard-title">
        <div>
          <p className="eyebrow">
            <GitPullRequest size={15} /> Review workspace
          </p>
          <h1>Dashboard</h1>
          <p className="muted">Your sessions, source and review activity.</p>
        </div>
        <button
          className="primary"
          onClick={() => {
            create.reset();
            setOpen(true);
          }}
        >
          <Plus size={16} /> New session
        </button>
      </div>
      {dash.isPending ? (
        <Loading label="Loading workspace totals…" />
      ) : dash.error ? (
        <ErrorState error={dash.error} retry={() => void dash.refetch()} />
      ) : (
        <DashboardMetrics data={dash.data} />
      )}
      <div className="dash-columns">
        <section className="box">
          <div className="section-title">
            <h2>Review sessions</h2>
            <GitPullRequest size={17} />
          </div>
          <div className="filters">
            <label className="search">
              <Search size={15} />
              <input
                aria-label="Search sessions"
                placeholder="Search sessions"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setOffset(0);
                }}
              />
            </label>
            <select
              aria-label="Ownership"
              value={scope}
              onChange={(e) => {
                setScope(e.target.value);
                setOffset(0);
              }}
            >
              <option value="all">All sessions</option>
              <option value="owned">Owned</option>
              <option value="shared">Shared</option>
            </select>
            <select
              aria-label="Session status"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setOffset(0);
              }}
            >
              <option value="">Any status</option>
              {["ACTIVE", "CLOSED", "ARCHIVED"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </div>
          {sessions.isPending ? (
            <Loading label="Loading sessions…" />
          ) : sessions.error ? (
            <ErrorState
              error={sessions.error}
              retry={() => void sessions.refetch()}
            />
          ) : (
            <>
              {sessions.data.items.length === 0 && (
                <Empty>No sessions match these filters.</Empty>
              )}
              {sessions.data.items.map((s) => (
                <div className="row" key={s.id}>
                  <Link href={`/sessions/${s.id}`}>
                    <strong>{s.title}</strong>
                    <small>
                      {s.ownerId === auth.user?.id ? "Owned" : "Shared"} ·{" "}
                      {date(s.updatedAt)}
                    </small>
                  </Link>
                  <Status value={s.status} />
                  <Link
                    aria-label={`Open ${s.title}`}
                    href={`/sessions/${s.id}`}
                  >
                    <ArrowUpRight size={16} />
                  </Link>
                </div>
              ))}
              <Pager
                offset={offset}
                next={sessions.data.page.nextOffset}
                move={setOffset}
              />
            </>
          )}
        </section>
        <div className="stack" style={{ margin: 0 }}>
          <section className="box">
            <h2>
              <FileCode size={15} /> Recent sessions
            </h2>
            {dash.data?.recentSessions.map((s) => (
              <div key={s.id} className="row">
                <Link href={`/sessions/${s.id}`}>{s.title}</Link>
                <Status value={s.status} />
              </div>
            ))}
            {dash.data?.recentSessions.length === 0 && (
              <Empty>No recent sessions.</Empty>
            )}
          </section>
          <section className="box">
            <h2>
              <MessageSquare size={15} /> Recent AI review activity
            </h2>
            {dash.data?.recentReviews.map((r) => (
              <div className="row" key={r.id}>
                <Link href={`/sessions/${r.sessionId}?review=${r.id}`}>
                  {date(r.createdAt)}
                </Link>
                <Status value={r.status} />
              </div>
            ))}
            {dash.data?.recentReviews.length === 0 && (
              <Empty>No saved AI reviews yet.</Empty>
            )}
          </section>
        </div>
      </div>
      <Modal title="Create review session" open={open} onOpenChange={setOpen}>
        <SessionForm
          save={(title, description) => create.mutate({ title, description })}
          pending={create.isPending}
          error={create.error}
        />
      </Modal>
    </div>
  );
}
