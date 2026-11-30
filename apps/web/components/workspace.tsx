"use client";

import type {
  ActivityInput,
  WorkspaceEvent,
  CodeFileMetadata,
  InlineComment,
  Page,
  Participant,
  Revision,
  RevisionMetadata,
  ReviewFinding,
  SessionDetail,
} from "@devcolab/shared-types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  GitCompare,
  GitPullRequest,
  MessageSquare,
  Plus,
  Save,
  Users,
  X,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { toast } from "sonner";
import { ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { participantColor, useRealtime } from "../lib/realtime";
import {
  canComment,
  canContribute,
  draft,
  finishSave,
  isDirty,
  reconcileDraft,
  reconcileCommitted,
  saveBody,
  type Draft,
  type FileData,
} from "../lib/workspace";
import type { Lines } from "./code-editor";
import { SessionForm } from "./dashboard";
import { FileForm } from "./file-controls";
import { FileTree } from "./file-tree";
import { RunReview } from "./run-review";
import { Comments, Members, Reviews } from "./review-panels";
import { date, Empty, ErrorState, Loading, Modal, Status } from "./ui";

const Editor = dynamic(
  () => import("./code-editor").then((m) => m.CodeEditor),
  { ssr: false, loading: () => <Loading label="Loading editor…" /> },
);
const Compare = dynamic(
  () => import("./code-editor").then((m) => m.CompareCode),
  { ssr: false },
);
const media = "(max-width: 850px)";
function subscribe(listener: () => void) {
  const query = window.matchMedia(media);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}
function small() {
  return window.matchMedia(media).matches;
}
function serverSmall() {
  return false;
}
type DialogMode =
  | "session"
  | "archive"
  | "restore"
  | "new"
  | "file"
  | "archive-file"
  | "history"
  | null;
type Display = { fileId: string; revision: Revision };
type Difference = {
  title: string;
  before: string;
  after: string;
  language: string;
};
type Conflict = { fileId: string; server: FileData };

export function Workspace({
  id,
  initialReview,
}: {
  id: string;
  initialReview?: string;
}) {
  const auth = useAuth(),
    cache = useQueryClient();
  const base = `/sessions/${id}`;
  const compact = useSyncExternalStore(subscribe, small, serverSmall);
  const [drafts, setDrafts] = useState<Draft[]>(
    () =>
      cache.getQueryData<Draft[]>(["workspace-drafts", auth.user?.id, id]) ??
      [],
  );
  const [selected, setSelected] = useState("");
  const [historical, setHistorical] = useState<Display | null>(null);
  const [diff, setDiff] = useState<Difference | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [members, setMembers] = useState(false);
  const [runReview, setRunReview] = useState(false);
  const [chosenReview, setChosenReview] = useState(initialReview);
  const findingSequence = useRef(0);
  const [dialog, setDialog] = useState<DialogMode>(null);
  const [panel, setPanel] = useState<"comments" | "reviews">(
    initialReview ? "reviews" : "comments",
  );
  const [mobile, setMobile] = useState<"files" | "editor" | "details">(
    initialReview ? "details" : "files",
  );
  const [showFiles, setShowFiles] = useState(true),
    [showDetails, setShowDetails] = useState(true);
  const [line, setLine] = useState<Lines>({ startLine: 1, endLine: 1 });
  const [jump, setJump] = useState<Lines>();
  const [error, setError] = useState<unknown>(null);
  const [historyOffset, setHistoryOffset] = useState(0);
  const [revoked, setRevoked] = useState(false);
  const [recoverable, setRecoverable] = useState<string[]>([]);
  const accessLost = useRef(false);
  const lastInput = useRef(0);
  const [remote, setRemote] = useState<Record<string, FileData>>({});
  const [pointer, setPointer] = useState<
    Pick<ActivityInput, "cursor" | "selection">
  >({ cursor: { line: 1, column: 1 } });
  const current = drafts.find((x) => x.file.id === selected);
  const view =
    historical?.fileId === selected ? historical.revision : undefined;
  const revision = view ?? current?.file.currentRevision;
  const dirty = current ? isDirty(current) : false;
  const anyDirty = drafts.some(isDirty);
  const fileBase = `${base}/files/${selected}`;
  const session = useQuery({
    queryKey: [base],
    queryFn: ({ signal }) => auth.api<SessionDetail>(base, { signal }),
  });
  const list = useQuery({
    queryKey: [base, "files"],
    queryFn: async ({ signal }) => {
      const items: CodeFileMetadata[] = [];
      let next: number | null = 0;
      while (next !== null) {
        const page: Page<CodeFileMetadata> = await auth.api(
          `${base}/files?limit=100&offset=${next}`,
          { signal },
        );
        items.push(...page.items);
        next = page.page.nextOffset;
      }
      return items;
    },
  });
  const owner = session.data?.ownerId === auth.user?.id;
  const participants = useQuery({
    queryKey: [base, "permissions", auth.user?.id],
    enabled: !!session.data && !owner,
    queryFn: async ({ signal }) => {
      let next: number | null = 0;
      while (next !== null) {
        const page: Page<Participant> = await auth.api(
          `${base}/members?limit=100&offset=${next}`,
          { signal },
        );
        const match = page.items.find((x) => x.userId === auth.user?.id);
        if (match) return match;
        next = page.page.nextOffset;
      }
      return null;
    },
  });
  const writable =
    !!session.data &&
    canContribute(session.data.status, owner, participants.data?.role);
  const fileWritable = writable && !current?.file.archivedAt && !view;
  const lines = useQuery({
    queryKey: [fileBase, "comments", revision?.version, "marks"],
    enabled: !!selected && !!revision && (!dirty || !!view),
    queryFn: ({ signal }) =>
      auth.api<Page<InlineComment>>(
        `${fileBase}/comments?version=${revision?.version}&limit=100`,
        { signal },
      ),
  });
  const revisions = useQuery({
    queryKey: [fileBase, "revisions", historyOffset],
    enabled: dialog === "history" && !!selected,
    queryFn: ({ signal }) =>
      auth.api<Page<RevisionMetadata>>(
        `${fileBase}/revisions?offset=${historyOffset}`,
        { signal },
      ),
  });

  function scopedQuery(key: readonly unknown[]) {
    return (
      typeof key[0] === "string" &&
      (key[0] === base || key[0].startsWith(base + "/"))
    );
  }
  function clearAccess() {
    accessLost.current = true;
    setRecoverable(drafts.filter(isDirty).map((item) => item.source));
    setDrafts([]);
    setRemote({});
    setHistorical(null);
    setRunReview(false);
    setDiff(null);
    setConflict(null);
    setRevoked(true);
    cache.removeQueries({ queryKey: ["workspace-drafts", auth.user?.id, id] });
    cache.removeQueries({ predicate: ({ queryKey }) => scopedQuery(queryKey) });
    void cache.invalidateQueries({ queryKey: ["dashboard"] });
    void cache.invalidateQueries({ queryKey: ["sessions"] });
  }
  function refreshWorkspace(event?: WorkspaceEvent) {
    if (accessLost.current) return;
    const belongs = ({ queryKey }: { queryKey: readonly unknown[] }) => {
      if (!scopedQuery(queryKey) || queryKey[1] === "review-options")
        return false;
      if (!event) return true;
      if (event.kind.startsWith("comment:"))
        return (
          queryKey[0] === `${base}/files/${event.fileId}` &&
          queryKey[1] === "comments"
        );
      if (event.kind.startsWith("file:"))
        return (
          (queryKey[0] === base && queryKey[1] === "files") ||
          (queryKey[0] === `${base}/files/${event.fileId}` &&
            queryKey[1] === "revisions")
        );
      return queryKey[0] === base;
    };
    void cache.invalidateQueries({ predicate: belongs });
    if (event) {
      void cache.invalidateQueries({ queryKey: ["dashboard"] });
      if (!event.fileId)
        void cache.invalidateQueries({ queryKey: ["sessions"] });
    }
    if (event && (!event.fileId || event.kind.startsWith("comment:"))) return;
    for (const item of drafts.filter(
      (item) => !event || event.fileId === item.file.id,
    )) {
      const id = item.file.id;
      void auth
        .api<FileData>(`${base}/files/${id}`)
        .then((file) => {
          if (accessLost.current) return;
          setRemote((previous) => {
            if (
              (previous[id]?.currentRevision.version ?? 0) >
                file.currentRevision.version ||
              (previous[id]?.archivedAt && !file.archivedAt)
            )
              return previous;
            return { ...previous, [id]: file };
          });
          setDrafts((items) =>
            items.map((item) =>
              item.file.id === id ? reconcileCommitted(item, file) : item,
            ),
          );
        })
        .catch(() => {});
    }
  }
  const live = useRealtime(id, {
    reconcile: refreshWorkspace,
    revoke: clearAccess,
    review: (event) => {
      if (accessLost.current) return;
      const options = { cancelRefetch: false };
      void cache.invalidateQueries({ queryKey: [base, "reviews"] }, options);
      void cache.invalidateQueries(
        {
          queryKey: [`${base}/reviews/${event.reviewId}`],
        },
        options,
      );
      void cache.invalidateQueries({ queryKey: ["dashboard"] }, options);
    },
  });
  const { publish } = live;
  const dirtyCode =
    !!current && current.source !== current.file.currentRevision.source;
  const latestVersion = current?.file.currentRevision.version;
  const archived = !!current?.file.archivedAt;
  useEffect(() => {
    if (live.connection !== "Connected" || revoked) return;
    if (!selected || !latestVersion || view || archived) {
      publish(null);
      return;
    }
    const editing = dirtyCode && fileWritable;
    if (dirtyCode && !editing) {
      publish(null);
      return;
    }
    const send = () => {
      if (editing && Date.now() - lastInput.current > 12000) {
        publish(null);
        return;
      }
      publish({
        fileId: selected,
        revision: latestVersion,
        editing,
        ...(dirtyCode ? { cursor: { line: 1, column: 1 } } : pointer),
      });
    };
    const delay = setTimeout(send, 150);
    const heartbeat = setInterval(send, 4500);
    return () => {
      clearTimeout(delay);
      clearInterval(heartbeat);
    };
    // Publishing targets the current socket through its ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    live.connection,
    revoked,
    selected,
    latestVersion,
    view,
    archived,
    pointer,
    dirtyCode,
    fileWritable,
  ]);
  useEffect(() => {
    if (live.connection === "Connected") publish(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, view, archived, live.connection]);
  useEffect(() => {
    cache.setQueryData(
      ["workspace-drafts", auth.user?.id, id],
      drafts.filter(isDirty),
    );
  }, [cache, drafts, id, auth.user?.id]);

  useEffect(() => {
    if (!anyDirty) return;
    const leave = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    const link = (e: MouseEvent) => {
      const anchor =
        e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (
        anchor &&
        anchor.getAttribute("href")?.startsWith("/") &&
        !window.confirm("Leave this workspace and discard unsaved changes?")
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", leave);
    document.addEventListener("click", link, true);
    return () => {
      window.removeEventListener("beforeunload", leave);
      document.removeEventListener("click", link, true);
    };
  }, [anyDirty]);

  function activate(fileId: string) {
    findingSequence.current++;
    setSelected(fileId);
    setPointer({ cursor: { line: 1, column: 1 } });
    setHistorical(null);
    setJump(undefined);
    setLine({ startLine: 1, endLine: 1 });
    setMobile("editor");
  }
  function openData(file: FileData) {
    if (accessLost.current) return;
    setDrafts((items) =>
      items.some((x) => x.file.id === file.id)
        ? items
        : [...items, draft(file)],
    );
    activate(file.id);
  }
  const open = useMutation({
    mutationFn: (fileId: string) =>
      auth.api<FileData>(`${base}/files/${fileId}`),
    onSuccess: openData,
    onError: setError,
  });
  function openFile(fileId: string) {
    setError(null);
    if (drafts.some((x) => x.file.id === fileId)) activate(fileId);
    else open.mutate(fileId);
  }
  function closeFile(fileId: string) {
    const found = drafts.find((x) => x.file.id === fileId);
    if (
      found &&
      isDirty(found) &&
      !window.confirm("Discard unsaved changes in this tab?")
    )
      return;
    const rest = drafts.filter((x) => x.file.id !== fileId);
    setDrafts(rest);
    if (selected === fileId) activate(rest.at(-1)?.file.id ?? "");
  }
  function updateCurrent(
    update: Partial<Pick<Draft, "source" | "path" | "language">>,
  ) {
    if (update.source !== undefined) lastInput.current = Date.now();
    setDrafts((items) =>
      items.map((x) => (x.file.id === selected ? { ...x, ...update } : x)),
    );
  }
  function invalidate() {
    void cache.invalidateQueries({ queryKey: [base] });
    void cache.invalidateQueries({ queryKey: ["dashboard"] });
    void cache.invalidateQueries({ queryKey: ["sessions"] });
  }
  const save = useMutation({
    mutationFn: (item: Draft) =>
      auth.api<FileData>(`${base}/files/${item.file.id}`, {
        method: "PATCH",
        body: JSON.stringify(saveBody(item)),
      }),
    onSuccess: (file, submitted) => {
      setDrafts((items) =>
        items.map((x) =>
          x.file.id === file.id ? finishSave(submitted, x, file) : x,
        ),
      );
      setConflict(null);
      invalidate();
      void cache.invalidateQueries({
        queryKey: [`${base}/files/${file.id}`, "revisions"],
      });
      toast.success(`Saved revision ${file.currentRevision.version}`);
    },
    onError: async (error, item) => {
      if (error instanceof ApiError && error.code === "REVISION_CONFLICT") {
        try {
          const server = await auth.api<FileData>(
            `${base}/files/${item.file.id}`,
          );
          setConflict({ fileId: item.file.id, server });
          return;
        } catch (failure) {
          setError(failure);
          return;
        }
      }
      setError(error);
    },
  });
  const action = useMutation({
    mutationFn: ({
      path,
      method,
      body,
    }: {
      path: string;
      method: string;
      body?: object;
    }) =>
      auth.api<SessionDetail | FileData | void>(path, {
        method,
        body: body ? JSON.stringify(body) : undefined,
      }),
    onSuccess: (data, operation) => {
      if (data && "currentRevision" in data) openData(data);
      if (operation.method === "DELETE" && selected) {
        setDrafts((items) => items.filter((x) => x.file.id !== selected));
        activate("");
      }
      invalidate();
      setDialog(null);
      toast.success("Workspace updated");
    },
  });
  function doSave() {
    if (current && fileWritable && dirty && !save.isPending) {
      setError(null);
      save.mutate(current);
    }
  }
  function showDialog(value: DialogMode) {
    action.reset();
    setHistoryOffset(0);
    setDialog(value);
  }
  async function loadHistory(version: number, compare = false) {
    setError(null);
    try {
      const loaded = await auth.api<Revision>(
        `${fileBase}/revisions/${version}`,
      );
      if (compare && current)
        setDiff({
          title: `Compare revision ${version} with revision ${current.file.currentRevision.version}`,
          before: loaded.source,
          after: current.file.currentRevision.source,
          language: loaded.language,
        });
      else {
        setHistorical({ fileId: selected, revision: loaded });
        setJump(undefined);
        setLine({ startLine: 1, endLine: 1 });
      }
      setDialog(null);
    } catch (error) {
      setError(error);
      setDialog(null);
    }
  }
  function chooseReview(reviewId: string) {
    findingSequence.current++;
    setChosenReview(reviewId);
    setHistorical(null);
    setJump(undefined);
    const url = new URL(window.location.href);
    if (reviewId) url.searchParams.set("review", reviewId);
    else url.searchParams.delete("review");
    window.history.replaceState(null, "", url);
  }
  async function finding(reviewId: string, item: ReviewFinding) {
    const pending = ++findingSequence.current;
    try {
      const result = await auth.api<{ fileId: string; revision: Revision }>(
        `${base}/reviews/${reviewId}/files/${item.fileId}`,
      );
      const existing = drafts.find((x) => x.file.id === item.fileId);
      const file =
        existing?.file ??
        (await auth.api<FileData>(`${base}/files/${item.fileId}`));
      if (accessLost.current || findingSequence.current !== pending) return;
      if (existing) activate(item.fileId);
      else openData(file);
      setHistorical(result);
      setJump({ startLine: item.startLine, endLine: item.endLine });
    } catch (error) {
      if (!accessLost.current && findingSequence.current === pending)
        setError(error);
    }
  }
  function exportDraft(source: string) {
    const url = URL.createObjectURL(new Blob([source], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "devcolab-unsaved.txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  if (
    revoked ||
    (session.error instanceof ApiError && session.error.status === 403)
  ) {
    return (
      <div className="center">
        <div className="notice" role="alert">
          <h1>Session access revoked</h1>
          <p className="muted">You do not have access to this action.</p>
          <div className="actions">
            {[
              ...recoverable,
              ...drafts.filter(isDirty).map((item) => item.source),
            ].map((source, index) => (
              <button key={index} onClick={() => exportDraft(source)}>
                Export local draft
              </button>
            ))}
            <Link className="button" href="/dashboard">
              Back to dashboard
            </Link>
          </div>
        </div>
      </div>
    );
  }
  if (session.isPending)
    return (
      <div className="center">
        <Loading label="Loading review session…" />
      </div>
    );
  if (session.error)
    return (
      <div className="center">
        <ErrorState
          error={session.error}
          retry={() => void session.refetch()}
        />
        <Link className="button" href="/dashboard">
          Back to dashboard
        </Link>
      </div>
    );
  const active = session.data.status === "ACTIVE";
  const manager = owner && active;
  const explorer = (
    <aside className="workspace-panel" aria-label="File explorer">
      <div className="panel-heading">
        <strong>Explorer</strong>
        {writable && (
          <button
            className="icon"
            aria-label="Add file"
            onClick={() => showDialog("new")}
          >
            <Plus size={16} />
          </button>
        )}
      </div>
      <div className="panel-content">
        {list.isPending ? (
          <Loading label="Loading files…" />
        ) : list.error ? (
          <ErrorState error={list.error} retry={() => void list.refetch()} />
        ) : (
          <>
            {list.data.length === 0 && <Empty>No active files.</Empty>}
            <FileTree files={list.data} selected={selected} open={openFile} />
          </>
        )}
      </div>
    </aside>
  );
  const middle = (
    <div className="editor-panel">
      <div className="file-tabs" role="group" aria-label="Open files">
        {drafts.map((item) => (
          <div
            className={selected === item.file.id ? "selected" : ""}
            key={item.file.id}
          >
            <button onClick={() => activate(item.file.id)}>
              {item.path.split("/").at(-1)}
              {isDirty(item) ? " •" : ""}
            </button>
            <button
              className="icon"
              aria-label={`Close ${item.path}`}
              onClick={() => closeFile(item.file.id)}
            >
              <X size={13} />
            </button>
          </div>
        ))}
      </div>
      {current && revision ? (
        <>
          <div className="editor-toolbar">
            <code>{view?.path ?? current.path}</code>
            <div className="actions">
              {view && (
                <button
                  onClick={() => {
                    setHistorical(null);
                    setJump(undefined);
                  }}
                >
                  Current revision
                </button>
              )}
              <button
                aria-label="Revision history"
                onClick={() => showDialog("history")}
              >
                <GitCompare size={15} /> History
              </button>
              {fileWritable && (
                <>
                  <button onClick={() => showDialog("file")}>
                    File settings
                  </button>
                  <button onClick={() => showDialog("archive-file")}>
                    Archive file
                  </button>
                  <button
                    className="primary"
                    disabled={!dirty || save.isPending}
                    onClick={doSave}
                  >
                    <Save size={15} />
                    {save.isPending ? "Saving…" : "Save"}
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="editor-body">
            <Editor
              key={`${selected}/${view ? "revision-" + view.version : "draft"}`}
              id={`${id}/${selected}/${view ? "revision-" + view.version : "draft"}`}
              language={view?.language ?? current.language}
              source={view?.source ?? current.source}
              readOnly={!fileWritable}
              light={auth.light}
              wrap={compact}
              marks={dirty && !view ? [] : (lines.data?.items ?? [])}
              jump={jump}
              onChange={(source) => updateCurrent({ source })}
              onSelect={setLine}
              onActivity={setPointer}
              remote={
                dirtyCode || view
                  ? []
                  : live.participants.filter(
                      (person) =>
                        person.userId !== auth.user?.id &&
                        person.activity?.fileId === selected &&
                        person.activity.revision === revision.version &&
                        !person.activity.editing,
                    )
              }
              onSave={doSave}
            />
          </div>
        </>
      ) : (
        <div className="editor-empty">
          {open.isPending ? (
            <Loading label="Opening file…" />
          ) : (
            <Empty>Select a file in the explorer to inspect its source.</Empty>
          )}
        </div>
      )}
      <div className="editor-status">
        <span>{revision?.language ?? "No file selected"}</span>
        {revision && (
          <span>
            {view ? "Historical revision" : "Revision"} {revision.version}
          </span>
        )}
        <span>
          {save.isPending ? "Saving" : dirty ? "Unsaved changes" : "Saved"}
        </span>
        <span>{list.isFetching ? "Requesting files" : live.connection}</span>
      </div>
    </div>
  );
  const sidebar = (
    <aside className="workspace-panel" aria-label="Review panels">
      <div className="panel-heading">
        <button
          aria-pressed={panel === "comments"}
          onClick={() => setPanel("comments")}
        >
          <MessageSquare size={15} /> Comments
        </button>
        <button
          aria-pressed={panel === "reviews"}
          onClick={() => setPanel("reviews")}
        >
          <GitPullRequest size={15} /> AI history
        </button>
      </div>
      {panel === "reviews" ? (
        <Reviews
          base={base}
          selected={chosenReview ?? ""}
          select={chooseReview}
          openFinding={(review, item) => void finding(review, item)}
        />
      ) : revision ? (
        <Comments
          key={`${selected}:${revision.version}`}
          base={fileBase}
          version={revision.version}
          lines={line}
          dirty={dirty && !view}
          canAdd={canComment(dirty, !!view, fileWritable)}
          canEdit={fileWritable && !dirty}
          owner={owner}
          onJump={(item) => {
            setJump({ ...item });
            if (compact) setMobile("editor");
          }}
        />
      ) : (
        <div className="panel-content">
          <Empty>Open a file to view its discussion.</Empty>
        </div>
      )}
    </aside>
  );
  const conflicting =
    conflict && drafts.find((x) => x.file.id === conflict.fileId);
  return (
    <div className="workspace">
      <div className="workspace-title">
        <div className="title-group">
          <Link
            className="button icon"
            aria-label="Back to dashboard"
            href="/dashboard"
          >
            <ArrowLeft size={16} />
          </Link>
          <div>
            <h1>{session.data.title}</h1>
            {session.data.description && (
              <p className="muted">{session.data.description}</p>
            )}
          </div>
          <Status value={session.data.status} />
        </div>
        <div className="actions">
          {writable && (
            <button
              className="primary"
              disabled={save.isPending}
              onClick={() => setRunReview(true)}
            >
              <GitPullRequest size={15} /> Run AI Review
            </button>
          )}
          <button onClick={() => setMembers(true)}>
            <Users size={15} /> Members
          </button>
          {manager && (
            <button onClick={() => showDialog("session")}>Edit session</button>
          )}
          {owner && (
            <button
              onClick={() =>
                showDialog(
                  session.data.status === "ARCHIVED" ? "restore" : "archive",
                )
              }
            >
              {session.data.status === "ARCHIVED" ? "Restore" : "Archive"}{" "}
              session
            </button>
          )}
        </div>
      </div>
      {runReview && writable && (
        <RunReview
          base={base}
          activeFile={selected}
          drafts={drafts}
          close={() => setRunReview(false)}
          saveDraft={(item) => save.mutateAsync(item)}
          accepted={(reviewId) => {
            if (accessLost.current) return;
            setRunReview(false);
            chooseReview(reviewId);
            setPanel("reviews");
            setShowDetails(true);
            setMobile("details");
            toast.success("AI review accepted");
          }}
        />
      )}
      <div className="live-bar">
        <span role="status" aria-label="Realtime connection">
          {live.connection}
        </span>
        <span aria-label="Online participants">
          {live.connection !== "Connected"
            ? "Presence unavailable"
            : live.participants.length
              ? `${live.participants.length} online`
              : "Loading presence"}
        </span>
        {live.participants.map((p) => (
          <span
            className={`live-person person-${participantColor(p.userId)}`}
            key={p.userId}
          >
            <span aria-hidden="true" className="presence-dot" />
            {p.displayName} · {p.role.toLowerCase()}
          </span>
        ))}
        {live.participants
          .filter(
            (p) =>
              p.userId !== auth.user?.id &&
              p.activity?.fileId === selected &&
              p.activity.editing,
          )
          .map((p) => (
            <span className="editing-indicator" key={p.userId}>
              {p.displayName} is editing
            </span>
          ))}
        <button onClick={live.toggle}>
          {live.enabled ? "Pause live updates" : "Resume live updates"}
        </button>
      </div>
      {current &&
        remote[selected] &&
        remote[selected].currentRevision.version >
          current.file.currentRevision.version &&
        dirty && (
          <div className="notice live-new">
            A newer server revision is available. Your draft is intact.{" "}
            <button
              onClick={() =>
                setConflict({ fileId: selected, server: remote[selected] })
              }
            >
              Compare with server
            </button>
          </div>
        )}
      {current && dirty && !fileWritable && (
        <div className="notice">
          This file is read-only. Your draft is still available.{" "}
          <button onClick={() => exportDraft(current.source)}>
            Export local draft
          </button>
        </div>
      )}
      {error !== null && (
        <div className="workspace-error">
          <ErrorState error={error} />
          <button onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}
      {participants.error && (
        <ErrorState
          error={participants.error}
          retry={() => void participants.refetch()}
        />
      )}
      {compact ? (
        <>
          <nav className="mobile-workspace" aria-label="Workspace panels">
            {(["files", "editor", "details"] as const).map((value) => (
              <button
                key={value}
                aria-pressed={mobile === value}
                onClick={() => setMobile(value)}
              >
                {value}
              </button>
            ))}
          </nav>
          <div className="compact-panel">
            {mobile === "files"
              ? explorer
              : mobile === "editor"
                ? middle
                : sidebar}
          </div>
        </>
      ) : (
        <>
          <div className="workspace-controls">
            <button
              aria-pressed={showFiles}
              onClick={() => setShowFiles(!showFiles)}
            >
              Explorer
            </button>
            <button
              aria-pressed={showDetails}
              onClick={() => setShowDetails(!showDetails)}
            >
              Review panel
            </button>
          </div>
          <div className="workspace-frame">
            <Group className="workspace-group" orientation="horizontal">
              {showFiles && (
                <Panel id="explorer" defaultSize="19%" minSize="14%">
                  {explorer}
                </Panel>
              )}
              {showFiles && <Separator className="separator" />}
              <Panel id="editor" defaultSize="54%" minSize="28%">
                {middle}
              </Panel>
              {showDetails && <Separator className="separator" />}
              {showDetails && (
                <Panel id="reviews" defaultSize="27%" minSize="20%">
                  {sidebar}
                </Panel>
              )}
            </Group>
          </div>
        </>
      )}
      <Members
        base={base}
        ownerId={session.data.ownerId}
        manageable={manager}
        open={members}
        onOpenChange={setMembers}
      />
      <Modal
        title="Edit session"
        open={dialog === "session"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        <SessionForm
          session={session.data}
          pending={action.isPending}
          error={action.error}
          save={(title, description) =>
            action.mutate({
              path: base,
              method: "PATCH",
              body: { title, description },
            })
          }
        />
      </Modal>
      <Modal
        title={
          dialog === "restore"
            ? "Restore this session?"
            : "Archive this session?"
        }
        description={
          dialog === "restore"
            ? "Restoring makes the workspace editable again."
            : "The session stays readable and its review history is preserved."
        }
        open={dialog === "archive" || dialog === "restore"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        {action.error && <ErrorState error={action.error} />}
        <button
          className="primary"
          disabled={action.isPending}
          onClick={() =>
            action.mutate({ path: `${base}/${dialog}`, method: "POST" })
          }
        >
          Confirm {dialog}
        </button>
      </Modal>
      <Modal
        title={dialog === "new" ? "Add source file" : "File settings"}
        open={dialog === "new" || dialog === "file"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        <FileForm
          key={dialog}
          creating={dialog === "new"}
          path={dialog === "file" ? current?.path : undefined}
          language={current?.language}
          pending={action.isPending}
          error={action.error}
          save={(data) => {
            if (dialog === "new")
              action.mutate({
                path: `${base}/files`,
                method: "POST",
                body: data,
              });
            else {
              updateCurrent({ path: data.path, language: data.language });
              setDialog(null);
            }
          }}
        />
      </Modal>
      <Modal
        title="Archive this file?"
        description={
          dirty
            ? "The file history stays available. Unsaved changes in this tab will be discarded."
            : "The file history stays available."
        }
        open={dialog === "archive-file"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        {action.error && <ErrorState error={action.error} />}
        <button
          disabled={action.isPending || !current}
          onClick={() =>
            current &&
            action.mutate({
              path: fileBase,
              method: "DELETE",
              body: { expectedRevision: current.file.currentRevision.version },
            })
          }
        >
          Confirm archive
        </button>
      </Modal>
      <Modal
        title="Revision history"
        open={dialog === "history"}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        {revisions.isPending ? (
          <Loading />
        ) : revisions.error ? (
          <ErrorState
            error={revisions.error}
            retry={() => void revisions.refetch()}
          />
        ) : (
          <>
            {revisions.data.items.map((item) => (
              <div key={item.version} className="row">
                <span>
                  Revision {item.version}
                  <small>
                    {date(item.createdAt)} · {item.path}
                  </small>
                </span>
                <div className="actions">
                  <button onClick={() => void loadHistory(item.version)}>
                    View
                  </button>
                  <button onClick={() => void loadHistory(item.version, true)}>
                    Compare
                  </button>
                </div>
              </div>
            ))}
            <div className="actions">
              <button
                disabled={historyOffset === 0}
                onClick={() => setHistoryOffset(historyOffset - 25)}
              >
                Previous
              </button>
              <button
                disabled={revisions.data.page.nextOffset === null}
                onClick={() =>
                  setHistoryOffset(revisions.data.page.nextOffset ?? 0)
                }
              >
                Next
              </button>
            </div>
          </>
        )}
      </Modal>
      <Modal
        title={diff?.title ?? "Compare revisions"}
        open={!!diff}
        onOpenChange={(open) => {
          if (!open) setDiff(null);
        }}
      >
        {diff && <Compare {...diff} light={auth.light} />}
      </Modal>
      <Modal
        title="Revision conflict"
        description="Another save reached the server first. Your local draft is still available."
        open={!!conflict}
        onOpenChange={(open) => {
          if (!open) setConflict(null);
        }}
      >
        {conflict && conflicting && (
          <>
            <Compare
              before={conflict.server.currentRevision.source}
              after={conflicting.source}
              language={conflicting.language}
              light={auth.light}
            />
            <div className="actions">
              <button onClick={() => exportDraft(conflicting.source)}>
                Export local draft
              </button>
              <button
                onClick={() => {
                  void navigator.clipboard.writeText(conflicting.source).then(
                    () => toast.success("Local draft copied"),
                    () => toast.error("Copy failed. Export the draft instead."),
                  );
                }}
              >
                Copy draft
              </button>
              <button
                className="primary"
                onClick={() => {
                  const id = conflict.fileId;
                  setDrafts((items) =>
                    items.map((x) =>
                      x.file.id === id ? reconcileDraft(x, conflict.server) : x,
                    ),
                  );
                  setConflict(null);
                  toast.info(
                    "Review and edit your draft before saving against the newer revision.",
                  );
                }}
              >
                Reconcile against revision{" "}
                {conflict.server.currentRevision.version}
              </button>
            </div>
          </>
        )}
      </Modal>
    </div>
  );
}
