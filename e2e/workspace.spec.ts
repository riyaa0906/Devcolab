import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

const demonstration = "docs/screenshots";
const password = "a browser only passphrase!";
const api = "http://127.0.0.1:4000/api";
let serial = 0;
function identity(label: string) {
  return {
    name: label,
    email: `${label.toLowerCase().replaceAll(" ", "-")}-${++serial}@example.invalid`,
  };
}

async function snapshot(page: Page, name: string) {
  if (process.env.DEVCOLAB_SCREENSHOTS === "1")
    await page.screenshot({
      path: `${demonstration}/${name}.png`,
      animations: "disabled",
      style: "[data-sonner-toaster] { visibility: hidden !important; }",
      fullPage: true,
    });
}
async function register(page: Page, user: ReturnType<typeof identity>) {
  await page.goto("/register");
  await page.getByLabel("Display name").fill(user.name);
  await page.getByLabel("Email address").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page
    .getByRole("button", { name: "Create account", exact: true })
    .click();
  await expect(page).toHaveURL(/\/login\?registered=1$/);
}
async function login(page: Page, user: ReturnType<typeof identity>) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
}
async function account(page: Page, name: string) {
  const user = identity(name);
  await register(page, user);
  await login(page, user);
  return user;
}
async function session(page: Page, title: string, photo = false) {
  await page.getByRole("button", { name: "New session" }).click();
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page
    .getByLabel("Description", { exact: true })
    .fill("A synthetic workspace for reviewing a small text utility.");
  if (photo) await snapshot(page, "create-session");
  await page
    .getByRole("button", { name: "Create session", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  return page.url();
}
async function file(page: Page, path = "src/normalize.ts") {
  await page.getByRole("button", { name: "Add file" }).click();
  await page.getByLabel("Relative path").fill(path);
  await page
    .getByLabel("Initial source")
    .fill(
      "export function normalize(value: string) {\n  return value.trim();\n}\n",
    );
  await page.getByRole("button", { name: "Create file" }).click();
  await expect(page.locator(".monaco-editor")).toBeVisible();
}
async function typeSource(page: Page, value: string) {
  const editor = page.locator(".monaco-editor").first();
  await editor.locator(".view-lines").click({ position: { x: 90, y: 16 } });
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(value);
  await expect(
    page.getByText("Unsaved changes", { exact: true }),
  ).toBeVisible();
}

test("public screens, registration, protected routing, and cross-tab login and logout", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: /Review code/ }),
  ).toBeVisible();
  await snapshot(page, "landing");
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login/);
  await snapshot(page, "login");
  await page.goto("/register");
  await expect(
    page.getByRole("heading", { name: "Create an account" }),
  ).toBeVisible();
  await snapshot(page, "registration");
  const user = await account(page, "Demo Reviewer");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  const tab = await context.newPage();
  await tab.goto("/dashboard");
  await expect(tab.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await context.clearCookies({ name: /^devcolab_access$/ });
  let refreshes = 0;
  for (const target of [page, tab])
    target.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/auth/refresh"))
        refreshes++;
    });
  await Promise.all([page.reload(), tab.reload()]);
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  await expect(tab.getByRole("heading", { name: "Dashboard" })).toBeVisible();
  expect(refreshes).toBe(1);
  await page.getByLabel("Profile actions").click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(tab).toHaveURL(/\/login/);
  await login(page, user);
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
});

test("sessions, Monaco saving, history, comments and responsive layouts", async ({
  page,
}) => {
  const errors: string[] = [];
  const workers = new Set<string>();
  page.on("worker", (worker) => workers.add(worker.url()));
  const unexpectedOrigins = new Set<string>();
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("request", (r) => {
    if (
      r.url().startsWith("http") &&
      !["http://127.0.0.1:3002", "http://127.0.0.1:4000"].includes(
        new URL(r.url()).origin,
      )
    )
      unexpectedOrigins.add(new URL(r.url()).origin);
  });
  await account(page, "Workspace Owner");
  const url = await session(page, "Parser review", true);
  await page.getByRole("button", { name: "Edit session" }).click();
  await page.getByLabel("Title", { exact: true }).fill("Parser workspace");
  await page.getByRole("button", { name: "Save session" }).click();
  await expect(
    page.getByRole("heading", { name: "Parser workspace" }),
  ).toBeVisible();
  await file(page);
  const separator = page.getByRole("separator").first();
  await expect(separator).toBeVisible();
  const size = await separator.getAttribute("aria-valuenow");
  await separator.press("ArrowRight");
  await expect(separator).not.toHaveAttribute("aria-valuenow", size ?? "");
  await typeSource(
    page,
    "export const normalize = (value: string) =>\n  value.trim().toLowerCase();",
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator(".editor-status")).toContainText("Revision 2");
  await expect(page.locator(".view-lines").first()).toContainText(
    "toLowerCase",
  );
  await snapshot(page, "workspace");
  await page.getByLabel("Comment text").fill("<b>Check Unicode cases</b>");
  await page.getByRole("button", { name: "Add comment" }).click();
  await expect(
    page.getByText("<b>Check Unicode cases</b>", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Lines \d/ }).click();
  await page.getByRole("button", { name: "Resolve", exact: true }).click();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();
  await page.getByRole("button", { name: "Reopen" }).click();
  await expect(
    page.getByRole("button", { name: "Resolve", exact: true }),
  ).toBeVisible();
  await snapshot(page, "inline-comments");
  await page.getByRole("button", { name: "Revision history" }).click();
  const old = page
    .getByRole("dialog")
    .getByText("Revision 1", { exact: false })
    .locator("..")
    .first();
  await old.getByRole("button", { name: "Compare" }).click();
  await expect(page.locator(".monaco-diff-editor")).toBeVisible();
  await snapshot(page, "revision-comparison");
  await page.getByRole("button", { name: "Close dialog" }).click();
  await page.getByRole("button", { name: "Revision history" }).click();
  await page
    .getByRole("dialog")
    .getByText("Revision 1", { exact: false })
    .locator("..")
    .first()
    .getByRole("button", { name: "View", exact: true })
    .click();
  await expect(page.locator(".editor-status")).toContainText(
    "Historical revision 1",
  );
  await expect(page.getByText("No comments on this revision.")).toBeVisible();
  await page.getByRole("button", { name: "Current revision" }).click();
  await page.reload();
  await page.getByRole("button", { name: /src\/normalize.ts/ }).click();
  await expect(page.locator(".view-lines").first()).toContainText(
    "toLowerCase",
  );
  await page.getByRole("button", { name: "Archive session" }).click();
  await page.getByRole("button", { name: "Confirm archive" }).click();
  await expect(
    page.getByRole("button", { name: "Restore session" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Add file" })).toHaveCount(0);
  await page.getByRole("button", { name: "Restore session" }).click();
  await page.getByRole("button", { name: "Confirm restore" }).click();
  await expect(page.getByRole("button", { name: "Add file" })).toBeVisible();
  await page.goto("/dashboard");
  await expect(
    page.getByRole("link", { name: "Open Parser workspace" }),
  ).toBeVisible();
  await snapshot(page, "dashboard");
  await page.getByRole("button", { name: "Toggle theme" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await snapshot(page, "light-dashboard");
  await page.goto(url);
  for (const width of [768, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(
      page.getByRole("navigation", { name: "Workspace panels" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "files", exact: true }).click();
    await page.getByRole("button", { name: /src\/normalize.ts/ }).click();
    await expect(page.locator(".monaco-editor")).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await snapshot(page, "mobile-workspace");
  await page.getByRole("button", { name: "files", exact: true }).click();
  await page.getByRole("button", { name: "Add file" }).click();
  await page.getByLabel("Relative path").fill("devcolab.toml");
  await page
    .getByRole("combobox", { name: "Language", exact: true })
    .selectOption("toml");
  await page
    .getByLabel("Initial source")
    .fill('name = "devcolab"\nenabled = true');
  await page.getByRole("button", { name: "Create file" }).click();
  await expect(page.locator(".editor-status")).toContainText("toml");
  await expect(page.locator(".view-lines").first()).toContainText("devcolab");
  expect(workers.size).toBeGreaterThan(0);
  expect(errors).toEqual([]);
  expect([...unexpectedOrigins]).toEqual([]);
});

test("two authenticated browser contexts reconcile a real revision conflict and enforce participant permissions", async ({
  page,
  browser,
}) => {
  const owner = await account(page, "Conflict Owner");
  const url = await session(page, "Concurrent source");
  await file(page, "src/conflict.ts");
  const context = await browser.newContext({
    baseURL: "http://127.0.0.1:3002",
  });
  try {
    const reviewerPage = await context.newPage();
    const reviewer = await account(reviewerPage, "Second Reviewer");
    await page.getByRole("button", { name: "Members", exact: true }).click();
    await page.getByLabel("Member email").fill(reviewer.email);
    await page.getByRole("button", { name: "Add member" }).click();
    await expect(page.getByText(reviewer.name, { exact: true })).toBeVisible();
    await snapshot(page, "members");
    await page.getByRole("button", { name: "Close dialog" }).click();
    await reviewerPage.getByLabel("Ownership").selectOption("shared");
    await expect(
      reviewerPage.getByRole("link", { name: "Open Concurrent source" }),
    ).toBeVisible();
    await reviewerPage.goto(url);
    await reviewerPage
      .getByRole("button", { name: /src\/conflict.ts/ })
      .click();
    await expect(
      reviewerPage.getByRole("button", { name: "Save", exact: true }),
    ).toBeVisible();
    await typeSource(page, "export const saved = 'owner';");
    await typeSource(reviewerPage, "export const saved = 'reviewer';");
    const result = await Promise.all(
      [page, reviewerPage].map(async (target) => {
        const response = target.waitForResponse(
          (r) =>
            r.request().method() === "PATCH" && r.url().includes("/files/"),
        );
        await target.getByRole("button", { name: "Save", exact: true }).click();
        return (await response).status();
      }),
    );
    expect(result.slice().sort()).toEqual([200, 409]);
    const loser = result[0] === 409 ? page : reviewerPage;
    await expect(
      loser.getByRole("dialog", { name: "Revision conflict" }),
    ).toBeVisible();
    await expect(
      loser.getByRole("button", { name: "Export local draft" }),
    ).toBeVisible();
    await expect(loser.locator(".monaco-diff-editor")).toContainText(
      loser === page ? "owner" : "reviewer",
    );
    await loser
      .getByRole("button", { name: /Reconcile against revision 2/ })
      .click();
    await expect(
      loser.getByText("Unsaved changes", { exact: true }),
    ).toBeVisible();
    await loser.getByRole("button", { name: "Save", exact: true }).click();
    await expect(loser.locator(".editor-status")).toContainText("Revision 3");
    await page.getByRole("button", { name: "Members", exact: true }).click();
    await page.getByLabel(`Role for ${reviewer.name}`).selectOption("VIEWER");
    await expect(page.getByLabel(`Role for ${reviewer.name}`)).toHaveValue(
      "VIEWER",
    );
    await reviewerPage.reload();
    await reviewerPage
      .getByRole("button", { name: /src\/conflict.ts/ })
      .click();
    await expect(
      reviewerPage.getByRole("button", { name: "Save", exact: true }),
    ).toHaveCount(0);
    const sessionId = url.split("/").at(-1);
    const denied = await reviewerPage.evaluate(
      async ({ api, sessionId }) =>
        (
          await fetch(`${api}/sessions/${sessionId}/files`, {
            method: "POST",
            credentials: "include",
            headers: {
              "X-DevColab-CSRF": "1",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              path: "denied.ts",
              language: "typescript",
              source: "",
            }),
          })
        ).status,
      { api, sessionId },
    );
    expect(denied).toBe(403);
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await page.getByRole("button", { name: "Confirm removal" }).click();
    await expect(page.getByLabel(`Role for ${reviewer.name}`)).toHaveCount(0);
    await reviewerPage.reload();
    await expect(
      reviewerPage.getByText("You do not have access to this action."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close dialog" }).click();
    await page.getByLabel("Profile actions").click();
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page).toHaveURL(/\/login/);
    await login(page, reviewer);
    await expect(
      page.getByRole("link", { name: "Open Concurrent source" }),
    ).toHaveCount(0);
    expect(owner.email).not.toBe(reviewer.email);
  } finally {
    await context.close();
  }
});

test("reads seeded AI findings, filters severity and agent, and navigates to reviewed source", async ({
  page,
}) => {
  const user = await account(page, "History Viewer");
  const fixture = spawnSync(
    "pnpm",
    [
      "--filter",
      "@devcolab/collab-server",
      "exec",
      "tsx",
      "tools/browser-history-fixture.ts",
    ],
    {
      encoding: "utf8",
      env: { ...process.env, BROWSER_FIXTURE_EMAIL: user.email },
    },
  );
  if (fixture.status !== 0)
    throw new Error("Could not assign synthetic history fixture");
  const id = fixture.stdout.trim().split("\n").at(-1);
  expect(id).toMatch(/^[a-f0-9-]{36}$/);
  await page.goto(`/sessions/${id}`);
  await page.getByRole("button", { name: "AI history" }).click();
  await expect(page.getByRole("heading", { name: "Findings" })).toBeVisible();
  await page.getByLabel("Severity").selectOption("MEDIUM");
  await page.getByLabel("Agent type").selectOption("BUG_DETECTION");
  await expect(
    page.getByRole("heading", { name: "Empty input throws" }),
  ).toBeVisible();
  await page.getByLabel("Severity").selectOption("CRITICAL");
  await expect(
    page.getByText("No findings match the selected filters."),
  ).toBeVisible();
  await page.getByLabel("Severity").selectOption("MEDIUM");
  await page.getByRole("button", { name: /Revision 1 · lines/ }).click();
  await expect(page.locator(".editor-status")).toContainText(
    "Historical revision 1",
  );
  await expect(page.locator(".monaco-editor")).toBeVisible();
  await snapshot(page, "ai-findings");
});

async function liveCapture(page: Page, name: string) {
  if (process.env.DEVCOLAB_REALTIME_SCREENSHOTS === "1")
    await page.screenshot({
      path: `${demonstration}/realtime-${name}.png`,
      animations: "disabled",
      fullPage: true,
      style: "[data-sonner-toaster] { visibility: hidden !important; }",
    });
}

function connection(page: Page) {
  return page.getByRole("status", { name: "Realtime connection" });
}
function online(page: Page) {
  return page.locator('[aria-label="Online participants"]');
}

async function together(
  ownerPage: Page,
  browser: import("@playwright/test").Browser,
  title: string,
  run: (peer: Page, url: string, name: string) => Promise<void>,
) {
  await account(ownerPage, "Live Owner");
  const url = await session(ownerPage, title);
  await file(ownerPage, "src/live.ts");
  const context = await browser.newContext({
    baseURL: "http://127.0.0.1:3002",
    viewport: { width: 1440, height: 950 },
  });
  try {
    const peer = await context.newPage();
    const reviewer = await account(peer, "Live Reviewer");
    await ownerPage
      .getByRole("button", { name: "Members", exact: true })
      .click();
    await ownerPage.getByLabel("Member email").fill(reviewer.email);
    await ownerPage.getByRole("button", { name: "Add member" }).click();
    await expect(
      ownerPage.getByRole("dialog").getByText(reviewer.name, { exact: true }),
    ).toBeVisible();
    await ownerPage.getByRole("button", { name: "Close dialog" }).click();
    await peer.goto(url);
    await peer
      .getByRole("button", { name: "src/live.ts", exact: true })
      .click();
    await expect(connection(ownerPage)).toHaveText("Connected", {
      timeout: 10000,
    });
    await expect(connection(peer)).toHaveText("Connected", { timeout: 10000 });
    await expect(online(ownerPage)).toHaveText("2 online", { timeout: 10000 });
    await run(peer, url, reviewer.name);
  } finally {
    await context.close();
  }
}

test("collaboration shows real participants, cursor and selection and removes them on disconnect", async ({
  page,
  browser,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.name));
  await together(
    page,
    browser,
    "Presence and selection",
    async (peer, _url, name) => {
      await expect(online(peer)).toHaveText("2 online");
      await peer
        .locator(".view-lines")
        .first()
        .click({ position: { x: 92, y: 16 } });
      await peer.keyboard.press("Shift+ArrowRight");
      await expect(
        page.locator(".remote-cursor").filter({ hasText: name }),
      ).toBeVisible({ timeout: 10000 });
      await expect(page.locator(".remote-selection").first()).toBeVisible({
        timeout: 10000,
      });
      await liveCapture(page, "participants");
      await peer.close();
      await expect(online(page)).toHaveText("1 online", { timeout: 10000 });
      await expect(
        page.locator(".remote-cursor").filter({ hasText: name }),
      ).toHaveCount(0);
      expect(errors).toEqual([]);
    },
  );
});

test("collaboration propagates comments and resolution without reload", async ({
  page,
  browser,
}) => {
  await together(page, browser, "Live discussion", async (peer) => {
    await page
      .getByLabel("Comment text")
      .fill("Check normalization on the saved source.");
    await page.getByRole("button", { name: "Add comment" }).click();
    await expect(
      peer.getByText("Check normalization on the saved source.", {
        exact: true,
      }),
    ).toBeVisible({ timeout: 10000 });
    await expect(
      peer.getByRole("heading", { name: "Comments · revision 1" }),
    ).toBeVisible();
    await liveCapture(peer, "comment");
    await page.getByRole("button", { name: "Resolve", exact: true }).click();
    await expect(peer.getByText("resolved", { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await page.getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(peer.getByText("resolved", { exact: true })).toHaveCount(0, {
      timeout: 10000,
    });
  });
});

test("collaboration updates clean Monaco and preserves a dirty draft through conflict reconciliation", async ({
  page,
  browser,
}) => {
  await together(page, browser, "Saved revision sync", async (peer) => {
    await typeSource(page, "export const firstSaved = 1;");
    await expect(
      peer.getByText("Live Owner is editing", { exact: true }),
    ).toBeVisible({ timeout: 10000 });
    await liveCapture(peer, "editing");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(peer.locator(".view-lines").first()).toContainText(
      "firstSaved",
      { timeout: 10000 },
    );
    await expect(peer.locator(".editor-status")).toContainText("Revision 2");
    await typeSource(peer, "export const preservedDraft = 2;");
    await typeSource(page, "export const newerServer = 3;");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      peer.getByText(/A newer server revision is available/),
    ).toBeVisible({ timeout: 10000 });
    await expect(peer.locator(".view-lines").first()).toContainText(
      "preservedDraft",
    );
    await liveCapture(peer, "new-revision");
    await peer.getByRole("button", { name: "Compare with server" }).click();
    await expect(peer.locator(".monaco-diff-editor")).toContainText(
      "newerServer",
    );
    await expect(peer.locator(".monaco-diff-editor")).toContainText(
      "preservedDraft",
    );
    await liveCapture(peer, "reconciliation");
    await peer
      .getByRole("button", { name: /Reconcile against revision 3/ })
      .click();
    await peer.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator(".view-lines").first()).toContainText(
      "preservedDraft",
      { timeout: 10000 },
    );
    await expect(page.locator(".editor-status")).toContainText("Revision 4");
  });
});

test("collaboration applies live role downgrade and revocation while another workspace stays usable", async ({
  page,
  browser,
}) => {
  await together(
    page,
    browser,
    "Live permission changes",
    async (peer, _url, name) => {
      await page.getByRole("button", { name: "Members", exact: true }).click();
      await page.getByLabel(`Role for ${name}`).selectOption("VIEWER");
      await expect(
        peer.getByRole("button", { name: "Save", exact: true }),
      ).toHaveCount(0, { timeout: 10000 });
      await page.getByRole("button", { name: "Remove", exact: true }).click();
      await page.getByRole("button", { name: "Confirm removal" }).click();
      await expect(
        peer.getByRole("heading", { name: "Session access revoked" }),
      ).toBeVisible({ timeout: 10000 });
      await expect(peer.locator(".monaco-editor")).toHaveCount(0);
      await peer.getByRole("link", { name: "Back to dashboard" }).click();
      await session(peer, "Independent reviewer workspace");
      await expect(connection(peer)).toHaveText("Connected", {
        timeout: 10000,
      });
      await expect(online(peer)).toHaveText("1 online", { timeout: 10000 });
    },
  );
});

test("collaboration rejoins after a controlled disconnection and reconciles missed events without dropping a draft", async ({
  page,
  browser,
}) => {
  await together(page, browser, "Reconnect with a draft", async (peer) => {
    await typeSource(peer, "const whileOfflineDraft = 1;");
    await peer.getByRole("button", { name: "Pause live updates" }).click();
    await expect(connection(peer)).toHaveText("Disconnected");
    await expect(online(page)).toHaveText("1 online", { timeout: 10000 });
    await liveCapture(peer, "disconnected");
    await typeSource(page, "const savedWhileOffline = 2;");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator(".editor-status")).toContainText("Revision 2");
    await peer.getByRole("button", { name: "Resume live updates" }).click();
    await expect(connection(peer)).toHaveText("Connected", { timeout: 10000 });
    await expect(
      peer.getByText(/A newer server revision is available/),
    ).toBeVisible({ timeout: 10000 });
    await expect(peer.locator(".view-lines").first()).toContainText(
      "whileOfflineDraft",
    );
  });
});

test("collaboration reconnects through HTTP refresh and disconnects after REST logout", async ({
  page,
  browser,
}) => {
  await together(
    page,
    browser,
    "Socket authentication lifecycle",
    async (peer) => {
      await peer.getByRole("button", { name: "Pause live updates" }).click();
      await expect(online(page)).toHaveText("1 online", { timeout: 10000 });
      await peer.context().clearCookies({ name: /^devcolab_access$/ });
      const refresh = peer.waitForResponse(
        (response) =>
          response.url().endsWith("/auth/refresh") &&
          response.request().method() === "POST",
      );
      await peer.getByRole("button", { name: "Resume live updates" }).click();
      expect((await refresh).status()).toBe(200);
      await expect(connection(peer)).toHaveText("Connected", {
        timeout: 10000,
      });
      await expect(online(page)).toHaveText("2 online", { timeout: 10000 });
      const status = await peer.evaluate(
        async (api) =>
          (
            await fetch(api + "/auth/logout", {
              method: "POST",
              credentials: "include",
              headers: { "X-DevColab-CSRF": "1" },
            })
          ).status,
        api,
      );
      expect(status).toBe(204);
      await expect(online(page)).toHaveText("1 online", { timeout: 10000 });
      await expect(peer).toHaveURL(/\/login/, { timeout: 10000 });
    },
  );
});

async function reviewPhoto(page: Page, name: string) {
  if (process.env.DEVCOLAB_REVIEW_SCREENSHOTS === "1")
    await page.screenshot({
      path: `${demonstration}/review-${name}.png`,
      animations: "disabled",
      fullPage: true,
      style: "[data-sonner-toaster] { visibility: hidden !important; }",
    });
}

async function reviewFile(
  page: Page,
  path: string,
  language: string,
  source: string,
) {
  await page.getByRole("button", { name: "Add file" }).click();
  await page.getByLabel("Relative path").fill(path);
  await page.getByLabel("Language").selectOption(language);
  await page.getByLabel("Initial source").fill(source);
  await page.getByRole("button", { name: "Create file" }).click();
  await expect(page.locator(".editor-toolbar code")).toHaveText(path);
}

const reviewStatus = (page: Page) =>
  page.getByRole("region", { name: "Review status" });
const reviewDialog = (page: Page) =>
  page.getByRole("dialog", { name: "Run AI Review" });
const reviewButton = (page: Page) =>
  page.getByRole("button", { name: "Run AI Review", exact: true });
const creation = (page: Page) =>
  page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/sessions\/[^/]+\/reviews$/.test(response.url()),
  );

test("bounded live Groq workspace review", async ({ page }, info) => {
  test.skip(
    process.env.DEVCOLAB_BROWSER_LIVE !== "1",
    "Explicit live run only",
  );
  test.setTimeout(110_000);
  const source = "export const add = (a: number, b: number) => a - b;\n";
  await account(page, "Live Review Demo");
  await session(page, "Synthetic Arithmetic Review");
  await reviewFile(page, "src/add.ts", "typescript", source);
  await reviewButton(page).click();
  await expect(
    reviewDialog(page).getByRole("checkbox", { checked: true }),
  ).toHaveCount(5);
  const accepted = creation(page);
  await reviewDialog(page)
    .getByRole("button", { name: "Submit review", exact: true })
    .click();
  const response = await accepted;
  expect(response.status()).toBe(202);
  const request = response.request().postDataJSON();
  expect(request.agents).toHaveLength(4);
  expect(request.files).toHaveLength(1);
  expect(request.files[0].expectedRevision).toBe(1);
  const { reviewId } = await response.json();
  const detail = `${response.url()}/${reviewId}`;
  const terminal =
    /Review completed\.|Some agents did not complete|Review failed\.|Review timed out\./;
  await expect(reviewStatus(page)).toContainText(terminal, { timeout: 65_000 });

  const evidence = await page.evaluate(
    async ({ detail, fileId }) => {
      async function read(path: string) {
        const response = await fetch(detail + path, { credentials: "include" });
        if (!response.ok)
          throw new Error(`Review evidence request failed: ${response.status}`);
        return response.json();
      }
      const [review, agents, findings, snapshot] = await Promise.all([
        read(""),
        read("/agents"),
        read("/findings"),
        read(`/files/${fileId}`),
      ]);
      return {
        review,
        agents: agents.items,
        findings: findings.items,
        snapshot,
      };
    },
    { detail, fileId: request.files[0].fileId },
  );
  await writeFile(
    info.outputPath("live-groq-evidence.json"),
    JSON.stringify(evidence, null, 2),
  );
  expect(evidence.snapshot.revision.source).toBe(source);
  expect(evidence.snapshot.revision.version).toBe(1);
  expect(evidence.agents).toHaveLength(4);
  for (const agent of evidence.agents) {
    expect(agent.attempt).toBe(1);
    expect(agent.provider).toBe("groq");
    expect(agent.model).toBe("openai/gpt-oss-20b");
  }
  await page.reload();
  await expect(reviewStatus(page)).toContainText(terminal);
  const photo = (name: string) =>
    page.screenshot({
      path: `${demonstration}/live-groq-${name}.png`,
      animations: "disabled",
      style: "[data-sonner-toaster] { visibility: hidden !important; }",
    });
  await photo("review");
  if (!evidence.findings.length) return;
  const finding = evidence.findings[0];
  expect(finding.provenance.length).toBeGreaterThan(0);
  await page.getByLabel("Severity").selectOption(finding.severity);
  const heading = page
    .getByRole("heading", { name: finding.title, exact: true })
    .first();
  await heading.scrollIntoViewIfNeeded();
  await photo("findings");
  await heading
    .locator("..")
    .getByRole("button", { name: /Revision 1 · lines/ })
    .click();
  await expect(page.locator(".editor-status")).toContainText(
    "Historical revision 1",
  );
  await expect(page.locator(".review-finding-line").first()).toBeVisible();
  await photo("source");
});

test("AI review submits two saved files, updates a viewer, and preserves historical navigation", async ({
  page,
  browser,
}) => {
  await account(page, "Review Demo Owner");
  const workspace = await session(page, "Text Utility Review");
  await reviewFile(
    page,
    "src/parse.py",
    "python",
    "def parse(value):\n    return value.strip()\n",
  );
  await reviewFile(
    page,
    "src/format.ts",
    "typescript",
    "export const format = (s: string) => s.trim();\n",
  );
  const context = await browser.newContext({
    baseURL: "http://127.0.0.1:3002",
  });
  try {
    const viewer = await context.newPage();
    const person = await account(viewer, "Review Demo Viewer");
    await page.getByRole("button", { name: "Members", exact: true }).click();
    await page.getByLabel("Member email").fill(person.email);
    await page
      .getByRole("combobox", { name: "Role", exact: true })
      .selectOption("VIEWER");
    await page.getByRole("button", { name: "Add member" }).click();
    await expect(
      page.getByRole("dialog").getByText(person.name, { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close dialog" }).click();
    await viewer.goto(workspace);
    await expect(connection(viewer)).toHaveText("Connected");
    await expect(reviewButton(viewer)).toHaveCount(0);
    await viewer.getByRole("button", { name: "AI history" }).click();
    await expect(viewer.getByText("No AI reviews yet.")).toBeVisible();

    await page
      .getByRole("button", { name: "src/parse.py", exact: true })
      .click();
    await typeSource(
      page,
      "def parse(value):\n    return value.lower().strip()\n",
    );
    await reviewButton(page).click();
    const dialog = reviewDialog(page);
    await expect(
      dialog.getByText(/Selected files have unsaved changes/),
    ).toBeVisible();
    await expect(
      dialog.getByRole("checkbox", { name: "Test Generation" }),
    ).toBeChecked();
    await dialog.getByRole("checkbox", { name: "Test Generation" }).uncheck();
    await dialog.getByRole("button", { name: "Select eligible files" }).click();
    await expect(dialog.getByText("Files · 2 selected")).toBeVisible();
    await reviewPhoto(page, "configuration");
    const accepted = creation(page);
    await dialog
      .getByRole("button", { name: "Review saved revisions", exact: true })
      .click();
    expect((await accepted).status()).toBe(202);
    await expect(page).toHaveURL(/\?review=[a-f0-9-]+$/);
    await expect(reviewStatus(page)).toContainText(
      /Accepted|Queued|Review is running/,
    );
    await reviewPhoto(page, "in-progress");
    await expect(reviewStatus(viewer)).toContainText("Review completed.", {
      timeout: 15000,
    });
    await expect(reviewStatus(page)).toContainText("1 finding", {
      timeout: 15000,
    });
    await expect(
      page.getByText("deterministic-fixture", { exact: false }).first(),
    ).toBeVisible();
    await expect(page.getByText("not selected", { exact: true })).toBeVisible();
    await reviewPhoto(page, "completed");
    await page.getByLabel("Severity").selectOption("CRITICAL");
    await expect(
      page.getByText("No findings match the selected filters."),
    ).toBeVisible();
    await page.getByLabel("Severity").selectOption("MEDIUM");
    await expect(
      page.getByText("Bug Detection, Code Quality, Security Analysis"),
    ).toBeVisible();
    await page
      .getByRole("heading", { name: "Deterministic review" })
      .scrollIntoViewIfNeeded();
    await reviewPhoto(page, "findings");
    await page.getByRole("button", { name: /Revision 1 · lines/ }).click();
    await expect(page.locator(".editor-status")).toContainText(
      "Historical revision 1",
    );
    await expect(page.locator(".review-finding-line").first()).toBeVisible();
    await reviewPhoto(page, "highlight");
    await page
      .getByRole("button", { name: "Current revision", exact: true })
      .click();
    await expect(
      page.getByText("Unsaved changes", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.locator(".editor-status")).toContainText("Revision 2");
    await page.getByRole("button", { name: /Revision 1 · lines/ }).click();
    await expect(page.locator(".editor-status")).toContainText(
      "Historical revision 1",
    );
    await expect(page.locator(".view-lines")).not.toContainText("lower()");
    await reviewPhoto(page, "historical");
    await page.reload();
    await expect(reviewStatus(page)).toContainText("Review completed.");
    await page.getByRole("button", { name: "Toggle theme" }).click();
    await reviewPhoto(page, "light-history");
  } finally {
    await context.close();
  }
});

test("AI review restores partial results after pausing the socket and reloading", async ({
  page,
}) => {
  await account(page, "Partial Review Owner");
  await session(page, "Partial Review Example");
  await reviewFile(
    page,
    "src/partial.py",
    "python",
    "# partial\ndef total(items):\n    return sum(items)\n",
  );
  await expect(connection(page)).toHaveText("Connected");
  await page.getByRole("button", { name: "Pause live updates" }).click();
  await reviewButton(page).click();
  const accepted = creation(page);
  await reviewDialog(page)
    .getByRole("button", { name: "Submit review" })
    .click();
  expect((await accepted).status()).toBe(202);
  await expect(page).toHaveURL(/\?review=[a-f0-9-]+$/);
  await page.reload();
  await expect(reviewStatus(page)).toContainText(
    "Some agents did not complete.",
    { timeout: 15000 },
  );
  await expect(
    page
      .getByRole("region", { name: "Agent executions" })
      .getByText("failed", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Deterministic review" }),
  ).toBeVisible();
  await reviewPhoto(page, "partial");
});

test("AI review rejects a stale dialog selection and reuses the key after lost acceptance", async ({
  page,
  browser,
}) => {
  await account(page, "Revision Review Owner");
  const workspace = await session(page, "Review Revision Checks");
  await reviewFile(
    page,
    "src/check.ts",
    "typescript",
    "export const value = 1;\n",
  );
  const collaborator = await browser.newContext({
    baseURL: "http://127.0.0.1:3002",
  });
  const peer = await collaborator.newPage();
  try {
    const editor = await account(peer, "Revision Review Colleague");
    await page.getByRole("button", { name: "Members", exact: true }).click();
    await page.getByLabel("Member email").fill(editor.email);
    await page.getByRole("button", { name: "Add member" }).click();
    await expect(
      page.getByRole("dialog").getByText(editor.name, { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close dialog" }).click();
    await reviewButton(page).click();
    const dialog = reviewDialog(page);
    await expect(dialog.getByText(/Saved revision 1/)).toBeVisible();
    const sessionId = workspace.split("/").at(-1);
    const listed = await page.request.get(
      `${api}/sessions/${sessionId}/files`,
      {
        headers: { Origin: "http://127.0.0.1:3002" },
      },
    );
    const fileId = (await listed.json()).items[0].id;
    const saved = await peer.request.patch(
      `${api}/sessions/${sessionId}/files/${fileId}`,
      {
        headers: { Origin: "http://127.0.0.1:3002", "X-DevColab-CSRF": "1" },
        data: { expectedRevision: 1, source: "export const value = 2;\n" },
      },
    );
    expect(saved.status()).toBe(200);
    await dialog.getByRole("button", { name: "Submit review" }).click();
    await expect(dialog.getByRole("alert")).toContainText(
      "A selected file changed.",
    );
    await dialog.getByRole("button", { name: "Close dialog" }).click();
    await reviewButton(page).click();
    await expect(dialog.getByText(/Saved revision 2/)).toBeVisible();

    const keys: string[] = [];
    let original = "";
    await page.route("**/api/sessions/*/reviews", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      keys.push(route.request().headers()["idempotency-key"]);
      if (keys.length === 1) {
        const response = await route.fetch();
        expect(response.status()).toBe(202);
        original = (await response.json()).reviewId;
        await route.abort();
      } else await route.continue();
    });
    await dialog.getByRole("button", { name: "Submit review" }).click();
    await expect(dialog.getByRole("alert")).toContainText("same selection");
    await dialog.getByRole("button", { name: "Submit review" }).click();
    await expect(reviewStatus(page)).toContainText("Review completed.", {
      timeout: 15000,
    });
    expect(keys).toEqual([keys[0], keys[0]]);
    expect(page.url()).toContain(original);
  } finally {
    await collaborator.close();
  }
});

test("AI review saves a dirty revision before acceptance and separates empty and failed reviews", async ({
  page,
}) => {
  await account(page, "Review Outcomes Owner");
  await session(page, "Independent Review Outcomes");
  await reviewFile(page, "src/outcome.py", "python", "value = 1\n");
  await typeSource(page, "# empty\nvalue = 2\n");
  await reviewButton(page).click();
  let response = creation(page);
  await reviewDialog(page)
    .getByRole("button", { name: "Save and review" })
    .click();
  const empty = await response;
  expect(empty.status()).toBe(202);
  expect(empty.request().postDataJSON().files[0].expectedRevision).toBe(2);
  const emptyId = (await empty.json()).reviewId;
  await expect(page).toHaveURL(new RegExp(emptyId));
  await expect(page.locator(".editor-status")).toContainText("Revision 2");

  await typeSource(page, "# all-fail\nvalue = 3\n");
  await reviewButton(page).click();
  response = creation(page);
  await reviewDialog(page)
    .getByRole("button", { name: "Save and review" })
    .click();
  const failed = await response;
  expect(failed.status()).toBe(202);
  const failedId = (await failed.json()).reviewId;
  expect(failedId).not.toBe(emptyId);
  await expect(reviewStatus(page)).toContainText("Review failed.", {
    timeout: 18000,
  });
  await page
    .getByRole("combobox", { name: "Stored review" })
    .selectOption(emptyId);
  await expect(
    page.getByText("Review completed with no findings."),
  ).toBeVisible();
});
