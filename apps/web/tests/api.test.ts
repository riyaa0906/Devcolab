import { afterEach, expect, it, vi } from "vitest";
import { ApiError, createApi, request } from "../lib/api";
import {
  canComment,
  canContribute,
  draft,
  finishSave,
  isDirty,
  saveBody,
} from "../lib/workspace";

afterEach(() => vi.unstubAllGlobals());

it("sends credentials and CSRF, then handles a 204 response", async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  await expect(
    request("/auth/logout", { method: "POST" }),
  ).resolves.toBeUndefined();
  expect(fetch).toHaveBeenCalledWith(
    expect.stringContaining("/api/auth/logout"),
    expect.objectContaining({
      credentials: "include",
      headers: expect.any(Headers),
    }),
  );
  const options = fetch.mock.calls as unknown as [string, RequestInit][];
  expect(new Headers(options[0][1].headers).get("X-DevColab-CSRF")).toBe("1");
});
it("normalizes backend failures and keeps the retry delay", async () => {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(
        JSON.stringify({
          error: { code: "RATE_LIMITED", message: "private detail" },
        }),
        { status: 429, headers: { "Retry-After": "30" } },
      ),
  );
  await expect(request("/dashboard")).rejects.toMatchObject({
    status: 429,
    code: "RATE_LIMITED",
    retryAfter: 30,
    message: "Too many requests. Try again shortly.",
  });
});
it("serializes simultaneous unauthorized responses in one tab and replays once", async () => {
  let fresh = false;
  let refreshes = 0;
  async function raw<T>(path: string): Promise<T> {
    if (path === "/auth/refresh") {
      refreshes++;
      fresh = true;
    } else if (!fresh) throw new ApiError(401, "UNAUTHORIZED", "");
    return { ok: true } as T;
  }
  const api = createApi(raw, async (run) => run());
  const results = await Promise.all([
    api.api("/dashboard"),
    api.api("/sessions"),
  ]);
  expect(results).toEqual([{ ok: true }, { ok: true }]);
  expect(refreshes).toBe(1);
});
it("rechecks the cookie after another tab finishes refreshing", async () => {
  let queue = Promise.resolve();
  let refreshed = false;
  let attempts = 0;
  async function lock<T>(run: () => Promise<T>) {
    const task = queue.then(run);
    queue = task.then(
      () => {},
      () => {},
    );
    return task;
  }
  async function raw<T>(path: string): Promise<T> {
    if (path === "/auth/refresh") {
      attempts++;
      refreshed = true;
    } else if (!refreshed) throw new ApiError(401, "UNAUTHORIZED", "");
    return {} as T;
  }
  await Promise.all([
    createApi(raw, lock).api("/dashboard"),
    createApi(raw, lock).api("/sessions"),
  ]);
  expect(attempts).toBe(1);
});
it("rejects old in-flight responses after an account reset and never refreshes 403", async () => {
  let resolve: ((value: object) => void) | undefined;
  const raw = vi.fn(
    async () =>
      new Promise<object>((done) => {
        resolve = done;
      }),
  );
  const client = createApi(raw as typeof request);
  const promise = client.api("/dashboard");
  client.reset();
  resolve?.({});
  await expect(promise).rejects.toMatchObject({ name: "AbortError" });
  const denied = vi.fn(async () => {
    throw new ApiError(403, "FORBIDDEN", "Denied");
  });
  await expect(createApi(denied).api("/dashboard")).rejects.toMatchObject({
    status: 403,
  });
  expect(denied).toHaveBeenCalledTimes(1);
});
it("keeps in-flight edits when a save completes and anchors comments only to saved current source", () => {
  const file = {
    id: "file",
    path: "a.ts",
    createdAt: "",
    updatedAt: "",
    archivedAt: null,
    currentRevision: {
      version: 1,
      path: "a.ts",
      language: "typescript",
      createdAt: "",
      source: "old",
    },
  };
  const initial = draft(file);
  const submitted = { ...initial, source: "save this" };
  expect(isDirty(initial)).toBe(false);
  expect(saveBody(submitted).expectedRevision).toBe(1);
  const updated = finishSave(
    submitted,
    { ...submitted, source: "new unsaved" },
    {
      ...file,
      currentRevision: {
        ...file.currentRevision,
        version: 2,
        source: "save this",
      },
    },
  );
  expect(updated.source).toBe("new unsaved");
  expect(canComment(isDirty(updated), false, true)).toBe(false);
  expect(canComment(false, true, true)).toBe(false);
  expect(canContribute("ARCHIVED", true)).toBe(false);
  expect(canContribute("ACTIVE", false, "VIEWER")).toBe(false);
});
