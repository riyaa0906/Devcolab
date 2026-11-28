import { cpSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const vs = dirname(require.resolve("monaco-editor"));
const target = new URL("./public/monaco/vs/", import.meta.url);
mkdirSync(target, { recursive: true });
cpSync(vs, target, { recursive: true });
cpSync(
  join(vs, "../../LICENSE"),
  new URL("./public/monaco/LICENSE", import.meta.url),
);
cpSync(
  join(vs, "../../ThirdPartyNotices.txt"),
  new URL("./public/monaco/ThirdPartyNotices.txt", import.meta.url),
);
