// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { loginSchema, registerSchema } from "../components/auth-form";
import { DashboardMetrics } from "../components/dashboard";
import { Empty, ErrorState, Loading, Modal } from "../components/ui";
import { FileForm } from "../components/file-controls";
import { ApiError } from "../lib/api";
import { safeReturn } from "../lib/auth";

afterEach(cleanup);
it("rejects invalid credentials and normalizes valid registration fields", () => {
  expect(
    loginSchema.safeParse({ email: "broken", password: "short" }).success,
  ).toBe(false);
  expect(
    registerSchema.parse({
      email: " EXAMPLE@example.invalid ",
      displayName: " Test ",
      password: "a secure passphrase",
    }),
  ).toMatchObject({ email: "example@example.invalid", displayName: "Test" });
  expect(safeReturn("//untrusted.invalid")).toBe("/dashboard");
});
it("renders dashboard metrics from response values and provides accessible loading and empty states", () => {
  render(
    <>
      <DashboardMetrics
        data={{
          owned: 2,
          shared: 1,
          active: 2,
          closed: 0,
          archived: 1,
          files: 8,
          reviews: 0,
          openComments: 4,
          recentSessions: [],
          recentReviews: [],
        }}
      />
      <Loading label="Loading sessions" />
      <Empty>No stored reviews.</Empty>
    </>,
  );
  expect(screen.getByText("Active files").parentElement?.textContent).toBe(
    "Active files8",
  );
  expect(screen.getByRole("status").textContent).toBe("Loading sessions");
  expect(screen.getByText("No stored reviews.")).toBeTruthy();
});

it("shows a sanitized failure and invokes its retry action", () => {
  let retries = 0;
  render(
    <ErrorState
      error={new ApiError(429, "RATE_LIMITED", "Too many requests.", 42)}
      retry={() => {
        retries++;
      }}
    />,
  );
  expect(screen.getByRole("alert").textContent).toContain("42 seconds");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(retries).toBe(1);
});

it("opens a labeled dialog and supports keyboard dismissal", () => {
  let open = true;
  render(
    <Modal
      title="Archive session"
      description="History remains readable."
      open={open}
      onOpenChange={(value) => {
        open = value;
      }}
    >
      <button>Confirm archive</button>
    </Modal>,
  );
  expect(
    screen
      .getByRole("dialog", { name: "Archive session" })
      .getAttribute("aria-describedby"),
  ).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(open).toBe(false);
});

it("keeps file settings and saves the requested language and relative path", () => {
  let result: unknown;
  render(
    <FileForm
      creating={false}
      path="src/example.ts"
      language="typescript"
      pending={false}
      error={null}
      save={(value) => {
        result = value;
      }}
    />,
  );
  fireEvent.change(screen.getByLabelText("Relative path"), {
    target: { value: "src/example.js" },
  });
  fireEvent.change(screen.getByLabelText("Language"), {
    target: { value: "javascript" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
  expect(result).toEqual({
    path: "src/example.js",
    language: "javascript",
    source: "",
  });
});
