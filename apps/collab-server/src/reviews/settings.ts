export function reviewSettings(env: NodeJS.ProcessEnv) {
  function integer(name: string, fallback: number, min: number, max: number) {
    const key = `AI_REVIEW_${name}`;
    const raw = env[key] ?? String(fallback);
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || value < min || value > max)
      throw new Error(`Invalid ${key}`);
    return value;
  }

  return {
    maxBytes: integer("MAX_BYTES", 512, 1, 24000),
    outputTokens: integer("OUTPUT_TOKENS", 768, 256, 2048),
    perUser: integer("PER_USER", 2, 1, 20),
    global: integer("GLOBAL", 20, 1, 200),
    concurrency: integer("CONCURRENCY", 1, 1, 4),
    requestsPerMinute: integer("RPM", 20, 1, 1000),
    requestsPerDay: integer("RPD", 800, 1, 100000),
    tokensPerMinute: integer("TPM", 7600, 1, 10000000),
    tokensPerDay: integer("TPD", 180000, 1, 100000000),
    timeout: integer("HTTP_TIMEOUT_MS", 55000, 1000, 190000),
    lease: integer("LEASE_MS", 70000, 6000, 300000),
    poll: integer("POLL_MS", 2000, 100, 60000),
    attempts: integer("ATTEMPTS", 2, 1, 3),
    backoff: integer("BACKOFF_MS", 5000, 100, 60000),
  };
}

export type ReviewSettings = ReturnType<typeof reviewSettings>;

export function workerConnection(
  env: NodeJS.ProcessEnv,
  settings: ReviewSettings,
) {
  if (env.AI_REVIEW_WORKER_ENABLED !== "true")
    throw new Error("AI review worker is disabled");
  let url: URL;
  try {
    url = new URL(env.AI_SERVICE_URL || "http://127.0.0.1:8000");
  } catch {
    throw new Error("Invalid AI_SERVICE_URL");
  }
  if (
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
      )) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("Invalid AI_SERVICE_URL");
  const secret = env.AI_INTERNAL_SECRET;
  if (!secret || secret.length < 32 || /[^\x21-\x7e]/.test(secret))
    throw new Error("Invalid AI_INTERNAL_SECRET");
  if (settings.lease < settings.timeout + 5000)
    throw new Error(
      "AI review lease must exceed HTTP timeout by at least 5000 ms",
    );
  return { url: new URL("/internal/v1/reviews/execute", url), secret };
}
