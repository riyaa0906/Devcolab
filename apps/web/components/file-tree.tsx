"use client";
import type { CodeFileMetadata } from "@devcolab/shared-types";
import { FileCode, FolderOpen } from "lucide-react";

type Folder = { folders: Map<string, Folder>; files: CodeFileMetadata[] };
function folder(): Folder {
  return { folders: new Map(), files: [] };
}

export function FileTree({
  files,
  selected,
  open,
}: {
  files: CodeFileMetadata[];
  selected: string;
  open(id: string): void;
}) {
  const root = folder();
  for (const file of files) {
    let node = root;
    for (const segment of file.path.split("/").slice(0, -1)) {
      const child = node.folders.get(segment) ?? folder();
      node.folders.set(segment, child);
      node = child;
    }
    node.files.push(file);
  }
  return <FileNodes node={root} selected={selected} open={open} />;
}

function FileNodes({
  node,
  selected,
  open,
}: {
  node: Folder;
  selected: string;
  open(id: string): void;
}) {
  return (
    <ul className="file-tree">
      {[...node.folders.entries()].map(([name, child]) => (
        <li key={name}>
          <details open>
            <summary>
              <FolderOpen size={14} />
              {name}
            </summary>
            <FileNodes node={child} selected={selected} open={open} />
          </details>
        </li>
      ))}
      {node.files.map((file) => (
        <li key={file.id}>
          <button
            aria-label={file.path}
            aria-current={selected === file.id ? "true" : undefined}
            title={file.path}
            className={`file-row ${selected === file.id ? "selected" : ""}`}
            onClick={() => open(file.id)}
          >
            <FileCode size={15} />
            <span>
              {file.path.split("/").at(-1)}
              <small>{file.currentRevision.language}</small>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
