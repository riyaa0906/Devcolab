"use client";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowLeft, ArrowRight, Code2, X } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { errorText } from "../lib/auth";

export function Brand() {
  return (
    <Link href="/" className="brand">
      <span>
        <Code2 size={19} />
      </span>
      DevColab
    </Link>
  );
}
export function Modal({
  title,
  description,
  open,
  onOpenChange,
  children,
}: {
  title: string;
  description?: string;
  open: boolean;
  onOpenChange(value: boolean): void;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content className="dialog">
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Description className={description ? "muted" : "sr-only"}>
            {description ?? title}
          </Dialog.Description>
          <Dialog.Close className="icon close" aria-label="Close dialog">
            <X size={18} />
          </Dialog.Close>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
export function ErrorState({
  error,
  retry,
}: {
  error: unknown;
  retry?: () => void;
}) {
  return (
    <div className="notice error" role="alert">
      {errorText(error)} {retry && <button onClick={retry}>Retry</button>}
    </div>
  );
}
export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="loading" role="status">
      <span />
      {label}
    </div>
  );
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}
export function Pager({
  offset,
  next,
  move,
  step = 25,
}: {
  offset: number;
  next: number | null;
  move(value: number): void;
  step?: number;
}) {
  return (
    <div className="pagination">
      <button
        disabled={offset === 0}
        onClick={() => move(Math.max(0, offset - step))}
      >
        <ArrowLeft size={14} /> Previous
      </button>
      <span>Page {Math.floor(offset / step) + 1}</span>
      <button
        disabled={next === null}
        onClick={() => next !== null && move(next)}
      >
        Next <ArrowRight size={14} />
      </button>
    </div>
  );
}
export function Status({ value }: { value: string }) {
  return (
    <span className={`status ${value.toLowerCase()}`}>
      <i />
      {value.toLowerCase().replaceAll("_", " ")}
    </span>
  );
}
export function date(value: string) {
  return new Date(value).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
