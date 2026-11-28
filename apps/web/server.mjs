import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const mode = process.argv[2];
if (mode !== "dev" && mode !== "start") {
  throw new Error("Use the dev or start package script to launch the web app");
}

const host = process.env.WEB_HOST ?? "127.0.0.1";
if (!host || /[\s/]/.test(host)) {
  throw new Error("WEB_HOST must be a hostname or IP address");
}

const value = process.env.WEB_PORT ?? "3002";
const port = Number(value);
if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
  throw new Error("WEB_PORT must be an integer from 1 to 65535");
}

const server = spawn(
  process.execPath,
  [
    require.resolve("next/dist/bin/next"),
    mode,
    ...(mode === "dev" ? ["--webpack"] : []),
    "--hostname",
    host,
    "--port",
    String(port),
  ],
  { stdio: "inherit" },
);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => server.kill(signal));
}
server.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal === "SIGINT" ? 130 : 143);
});
