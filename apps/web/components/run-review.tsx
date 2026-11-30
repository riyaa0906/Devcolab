"use client";

import type {
  AgentType,
  AIReviewAcceptance,
  AIReviewOptions,
  AIReviewSubmission,
} from "@devcolab/shared-types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import {
  agentLabels,
  reviewAgents,
  reviewError,
  reviewKey,
  selectionFits,
} from "../lib/ai-review";
import { useAuth } from "../lib/auth";
import { isDirty, type Draft, type FileData } from "../lib/workspace";
import { ErrorState, Loading, Modal } from "./ui";

export function RunReview({
  base,
  activeFile,
  drafts,
  close,
  accepted,
  saveDraft,
}: {
  base: string;
  activeFile: string;
  drafts: Draft[];
  close(): void;
  accepted(reviewId: string): void;
  saveDraft(draft: Draft): Promise<FileData>;
}) {
  const auth = useAuth();
  const cache = useQueryClient();
  const storage = `devcolab-review-requests:${auth.user?.id}:${base}`;
  const [pending] = useState(() => {
    try {
      const stored: unknown = JSON.parse(
        sessionStorage.getItem(storage) ?? "[]",
      );
      return new Map<string, string>(Array.isArray(stored) ? stored : []);
    } catch {
      return new Map<string, string>();
    }
  });
  const [selected, setSelected] = useState<string[]>(
    activeFile ? [activeFile] : [],
  );
  const [agents, setAgents] = useState<AgentType[]>(reviewAgents);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const flight = useRef(false);
  const options = useQuery({
    queryKey: [base, "review-options"],
    queryFn: ({ signal }) =>
      auth.api<AIReviewOptions>(base + "/review-options", { signal }),
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const data = options.data;
  const files =
    data?.files.filter((file) => selected.includes(file.fileId)) ?? [];
  const dirty = drafts.filter(
    (item) => selected.includes(item.file.id) && isDirty(item),
  );
  const saveCandidates = files.map((file) => {
    const local = dirty.find((item) => item.file.id === file.fileId);
    return local
      ? {
          ...file,
          sourceBytes: new TextEncoder().encode(
            local.source.replace(/\r\n?/g, "\n"),
          ).length,
          pathBytes: new TextEncoder().encode(local.path).length,
        }
      : file;
  });
  const complete =
    !!data && files.length === selected.length && !options.isFetching;
  const ready = complete && selectionFits(data, files, agents.length);
  const saveReady =
    complete && selectionFits(data, saveCandidates, agents.length);
  const persist = () => {
    try {
      sessionStorage.setItem(storage, JSON.stringify([...pending].slice(-32)));
    } catch {
      // The mounted dialog can still retry using its in-memory keys.
    }
  };

  async function submit(save: boolean) {
    if (flight.current || (save ? !saveReady : !ready)) return;
    flight.current = true;
    setBusy(true);
    setError("");
    try {
      const versions = new Map(
        files.map((file) => [file.fileId, file.version]),
      );
      if (save) {
        for (const item of dirty) {
          const updated = await saveDraft(item);
          versions.set(updated.id, updated.currentRevision.version);
        }
      }
      const input: AIReviewSubmission = {
        files: files.map((file) => ({
          fileId: file.fileId,
          expectedRevision: versions.get(file.fileId)!,
        })),
        agents,
      };
      const { key, fingerprint } = reviewKey(input, pending, () =>
        crypto.randomUUID(),
      );
      persist();
      const result = await auth.api<AIReviewAcceptance>(base + "/reviews", {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: JSON.stringify(input),
      });
      pending.delete(fingerprint);
      persist();
      void cache.invalidateQueries({ queryKey: [base, "reviews"] });
      void cache.invalidateQueries({ queryKey: ["dashboard"] });
      accepted(result.reviewId);
    } catch (error) {
      setError(reviewError(error));
    } finally {
      flight.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Run AI Review"
      open
      onOpenChange={(open) => !open && !flight.current && close()}
      description="Review saved revisions with selected agents. AI findings can be inaccurate."
    >
      {options.error ? (
        <ErrorState
          error={options.error}
          retry={() => void options.refetch()}
        />
      ) : !data ? (
        <Loading label="Loading eligible files…" />
      ) : (
        <div className="stack review-config">
          <fieldset disabled={busy}>
            <legend>Files · {files.length} selected</legend>
            <div className="actions">
              <button
                onClick={() =>
                  setSelected(
                    data.files.some((file) => file.fileId === activeFile)
                      ? [activeFile]
                      : [],
                  )
                }
                disabled={!activeFile}
              >
                Current file
              </button>
              <button
                onClick={() => {
                  const eligible: typeof files = [];
                  for (const file of data.files) {
                    if (selectionFits(data, [...eligible, file], agents.length))
                      eligible.push(file);
                  }
                  setSelected(eligible.map((file) => file.fileId));
                }}
              >
                Select eligible files
              </button>
            </div>
            <div className="review-checklist">
              {data.files.map((file) => (
                <label key={file.fileId}>
                  <input
                    type="checkbox"
                    checked={selected.includes(file.fileId)}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked
                          ? [...selected, file.fileId]
                          : selected.filter((id) => id !== file.fileId),
                      )
                    }
                  />
                  <span>
                    {file.path}
                    <small>
                      Saved revision {file.version} · {file.sourceBytes} bytes
                    </small>
                  </span>
                </label>
              ))}
              {!data.files.length && (
                <p>No active files are eligible for review.</p>
              )}
            </div>
            <small>
              Up to {data.maxFiles} files · {data.maxBytes} source and path
              bytes · provider budget applies
            </small>
          </fieldset>
          <fieldset disabled={busy}>
            <legend>Agents</legend>
            <div className="review-checklist">
              {reviewAgents.map((agent) => (
                <label key={agent}>
                  <input
                    type="checkbox"
                    checked={agents.includes(agent)}
                    onChange={(e) =>
                      setAgents(
                        e.target.checked
                          ? [...agents, agent]
                          : agents.filter((value) => value !== agent),
                      )
                    }
                  />
                  {agentLabels[agent]}
                </label>
              ))}
            </div>
          </fieldset>
          {!!dirty.length && (
            <p className="notice">
              Selected files have unsaved changes. Review saved revisions, or
              save your drafts first. A save conflict stops submission and
              preserves your draft.
            </p>
          )}
          {selected.length > 0 &&
            !ready &&
            !saveReady &&
            !options.isFetching &&
            !error && (
              <p role="status">
                Select fewer files or agents to fit the review limits.
              </p>
            )}
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
          <div className="actions">
            <button
              className="primary"
              disabled={!ready || busy}
              onClick={() => void submit(false)}
            >
              {busy
                ? "Submitting…"
                : dirty.length
                  ? "Review saved revisions"
                  : "Submit review"}
            </button>
            {!!dirty.length && (
              <button
                disabled={!saveReady || busy}
                onClick={() => void submit(true)}
              >
                Save and review
              </button>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
