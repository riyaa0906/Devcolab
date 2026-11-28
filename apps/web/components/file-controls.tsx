"use client";
import { useState, type FormEvent } from "react";
import { languages } from "../lib/workspace";
import { ErrorState } from "./ui";

export function FileForm({
  path = "",
  language = "typescript",
  creating,
  pending,
  error,
  save,
}: {
  path?: string;
  language?: string;
  creating: boolean;
  pending: boolean;
  error: unknown;
  save(value: { path: string; language: string; source: string }): void;
}) {
  const [source, setSource] = useState(""),
    [importError, setImportError] = useState("");
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    save({
      path: String(data.get("path")),
      language: String(data.get("language")),
      source,
    });
  }
  return (
    <form onSubmit={submit}>
      <label>
        Relative path
        <input
          name="path"
          required
          maxLength={240}
          defaultValue={path}
          placeholder="src/example.ts"
        />
      </label>
      <label>
        Language
        <select name="language" defaultValue={language}>
          {languages.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      {creating && (
        <>
          <label>
            Initial source
            <textarea
              value={source}
              onChange={(e) => setSource(e.target.value)}
              spellCheck={false}
            />
          </label>
          <label>
            Import a text file
            <input
              type="file"
              accept="text/*,.ts,.tsx,.js,.jsx,.py,.json,.md,.sql,.go,.rs,.toml,.yaml,.yml"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                if (
                  file.size > 131072 ||
                  (file.type &&
                    !/^(text\/|application\/(json|xml|javascript))/.test(
                      file.type,
                    ))
                ) {
                  setImportError("Choose a text file no larger than 128 KiB.");
                  return;
                }
                try {
                  const content = new TextDecoder("utf-8", {
                    fatal: true,
                  }).decode(await file.arrayBuffer());
                  if (content.includes(String.fromCharCode(0)))
                    throw new Error();
                  setSource(content);
                  setImportError("");
                } catch {
                  setImportError("That file is not valid UTF-8 text.");
                }
              }}
            />
          </label>
        </>
      )}
      {importError && (
        <p className="error" role="alert">
          {importError}
        </p>
      )}
      {Boolean(error) && <ErrorState error={error} />}
      <button className="primary" disabled={pending}>
        {creating ? "Create file" : "Apply changes"}
      </button>
    </form>
  );
}
