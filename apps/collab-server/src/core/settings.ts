export function readCoreSettings(env: NodeJS.ProcessEnv) {
  function integer(key: string, fallback: number, maximum: number) {
    const value = env[key] ?? String(fallback);
    if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > maximum)
      throw new Error(`Invalid ${key}`);
    return Number(value);
  }
  return {
    sessions: integer("CORE_MAX_OWNED_SESSIONS", 100, 10000),
    members: integer("CORE_MAX_MEMBERS", 50, 1000),
    files: integer("CORE_MAX_FILES", 100, 1000),
    bytes: integer("CORE_MAX_SOURCE_BYTES", 131072, 1048576),
    revisions: integer("CORE_MAX_REVISIONS", 500, 10000),
    comments: integer("CORE_MAX_COMMENTS_PER_FILE", 1000, 10000),
    reads: integer("CORE_READS_PER_MINUTE", 240, 10000),
    writes: integer("CORE_WRITES_PER_MINUTE", 90, 10000),
  };
}
export type CoreSettings = ReturnType<typeof readCoreSettings>;
