import { spawnSync } from "node:child_process";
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
