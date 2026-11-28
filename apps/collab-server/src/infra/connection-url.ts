export function connectionUrl(
  key: "DATABASE_URL" | "REDIS_URL",
): string | undefined {
  const value = process.env[key];
  if (value === undefined) return;

  const schemes =
    key === "DATABASE_URL"
      ? ["postgresql:", "postgres:"]
      : ["redis:", "rediss:"];
  const url = URL.canParse(value) ? new URL(value) : null;
  const validPath =
    key === "DATABASE_URL"
      ? (url?.pathname.length ?? 0) > 1
      : /^\/?\d*$/.test(url?.pathname ?? "");
  const port = url?.port ? Number(url.port) : undefined;
  if (
    !url ||
    !schemes.includes(url.protocol) ||
    !url.hostname ||
    !validPath ||
    port === 0 ||
    url.hash ||
    value !== value.trim()
  ) {
    throw new Error(
      `${key} must be a valid ${key === "DATABASE_URL" ? "PostgreSQL database" : "Redis"} URL`,
    );
  }
  // Validate percent escapes before the underlying drivers consume user info.
  try {
    for (const part of [url.username, url.password, url.pathname])
      decodeURIComponent(part);
  } catch {
    throw new Error(`${key} has invalid URL encoding`);
  }
  return value;
}
