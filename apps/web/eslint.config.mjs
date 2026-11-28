import next from "@next/eslint-plugin-next";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import base from "../../eslint.config.mjs";

export default defineConfig(
  globalIgnores(["public/monaco/**", ".next/**", "out/**", "next-env.d.ts"]),
  base,
  {
    files: ["**/*.{js,mjs,jsx,ts,tsx}"],
    plugins: { "@next/next": next, "react-hooks": reactHooks },
    rules: {
      ...next.configs.recommended.rules,
      ...next.configs["core-web-vitals"].rules,
      ...reactHooks.configs.recommended.rules,
    },
  },
);
