"use client";
import { Editor, loader, type OnMount } from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import { useEffect, useRef, useState } from "react";
import { Loading } from "./ui";

loader.config({ paths: { vs: "/monaco/vs" } });
function editorLanguage(language: string) {
  if (language === "jsx") return "javascript";
  if (language === "tsx") return "typescript";
  if (language === "bash") return "shell";
  if (language === "c") return "cpp";
  return language;
}

function registerLanguages(monaco: typeof import("monaco-editor")) {
  if (monaco.languages.getLanguages().some(({ id }) => id === "toml")) return;
  monaco.languages.register({ id: "toml", extensions: [".toml"] });
  monaco.languages.setMonarchTokensProvider("toml", {
    tokenizer: {
      root: [
        [/#.*$/, "comment"],
        [/^\s*\[\[?[^\]]+\]\]?/, "type.identifier"],
        [/[-\w.]+(?=\s*=)/, "key"],
        [/"(?:[^"\\]|\\.)*"|'[^']*'/, "string"],
        [/\b(?:true|false)\b/, "keyword"],
        [/[+-]?\d[\d_]*(?:\.[\d_]+)?/, "number"],
        [/[=\[\]{},]/, "delimiter"],
      ],
    },
  });
}

export type Lines = { startLine: number; endLine: number };
export function CodeEditor({
  id,
  language,
  source,
  readOnly,
  light,
  marks,
  jump,
  wrap,
  onChange,
  onSave,
  onSelect,
}: {
  id: string;
  language: string;
  source: string;
  readOnly: boolean;
  light: boolean;
  marks: Lines[];
  jump?: Lines;
  wrap?: boolean;
  onChange(value: string): void;
  onSave(): void;
  onSelect(value: Lines): void;
}) {
  const callbacks = useRef({ onSave, onSelect });
  const [instance, setInstance] = useState<editor.IStandaloneCodeEditor | null>(
    null,
  );
  useEffect(() => {
    callbacks.current = { onSave, onSelect };
  }, [onSave, onSelect]);
  const mount: OnMount = (value, monaco) => {
    setInstance(value);
    value.addAction({
      id: "devcolab.save",
      label: "Save revision",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => callbacks.current.onSave(),
    });
    const selection = value.onDidChangeCursorSelection(({ selection }) =>
      callbacks.current.onSelect({
        startLine: selection.startLineNumber,
        endLine:
          selection.endLineNumber > selection.startLineNumber &&
          selection.endColumn === 1
            ? selection.endLineNumber - 1
            : selection.endLineNumber,
      }),
    );
    const models = value.onDidChangeModel(({ oldModelUrl }) => {
      if (!oldModelUrl) return;
      const oldModel = monaco.editor.getModel(oldModelUrl);
      queueMicrotask(() => {
        if (oldModel && !oldModel.isDisposed() && oldModel !== value.getModel())
          oldModel.dispose();
      });
    });
    value.onDidDispose(() => {
      selection.dispose();
      models.dispose();
    });
  };
  useEffect(() => {
    if (!instance) return;
    const decorations = instance.createDecorationsCollection(
      marks.map(({ startLine, endLine }) => ({
        range: {
          startLineNumber: startLine,
          startColumn: 1,
          endLineNumber: endLine,
          endColumn: 1,
        },
        options: {
          isWholeLine: true,
          className: "comment-line",
          linesDecorationsClassName: "comment-gutter",
        },
      })),
    );
    return () => decorations.clear();
  }, [instance, marks, id]);
  useEffect(() => {
    if (!instance || !jump) return;
    instance.setSelection({
      startLineNumber: jump.startLine,
      startColumn: 1,
      endLineNumber: jump.endLine,
      endColumn: 1,
    });
    instance.revealLineInCenter(jump.startLine);
  }, [instance, jump, id]);
  return (
    <Editor
      path={`inmemory://devcolab/${id}.${({ typescript: "ts", javascript: "js" } as Record<string, string>)[language] ?? language}`}
      value={source}
      language={editorLanguage(language)}
      theme={light ? "vs" : "vs-dark"}
      loading={<Loading label="Loading Monaco…" />}
      beforeMount={registerLanguages}
      onMount={mount}
      onChange={(value) => {
        if (!readOnly) onChange(value ?? "");
      }}
      options={{
        readOnly,
        automaticLayout: true,
        fontSize: 14,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        accessibilitySupport: "auto",
        ariaLabel: "Source editor",
        padding: { top: 10 },
        wordWrap: wrap ? "on" : "off",
      }}
    />
  );
}

export function CompareCode({
  before,
  after,
  language,
  light,
}: {
  before: string;
  after: string;
  language: string;
  light: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let dispose: (() => void) | undefined;
    void loader
      .init()
      .then((monaco) => {
        if (!active || !container.current) return;
        registerLanguages(monaco);
        monaco.editor.setTheme(light ? "vs" : "vs-dark");
        const widget = monaco.editor.createDiffEditor(container.current, {
          readOnly: true,
          originalEditable: false,
          minimap: { enabled: false },
          automaticLayout: true,
          enableSplitViewResizing: true,
          renderSideBySide: container.current.clientWidth > 540,
        });
        const original = monaco.editor.createModel(
          before,
          editorLanguage(language),
        );
        const modified = monaco.editor.createModel(
          after,
          editorLanguage(language),
        );
        widget.setModel({ original, modified });
        dispose = () => {
          widget.setModel(null);
          widget.dispose();
          original.dispose();
          modified.dispose();
        };
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      dispose?.();
    };
  }, [before, after, language, light]);
  return (
    <div className="diff-dialog">
      {failed && (
        <p className="error" role="alert">
          The revision comparison could not load.
        </p>
      )}
      <div ref={container} className="diff-body" />
    </div>
  );
}
