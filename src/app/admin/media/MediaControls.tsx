"use client";

import { useCallback, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, Trash2, Upload } from "lucide-react";

import type { MediaActionResult } from "@/lib/media/assets";

import { ReasonDialog } from "../_ui/ReasonDialog";
import { deleteOrphanAssetAction, saveAltTextAction } from "./actions";

/**
 * The three things on this page a server component cannot do.
 *
 * It value-imports only from `./actions` (a `"use server"` module, which is an
 * RPC boundary and safe) and type-imports from `@/lib/media/assets`, which
 * carries no `import "server-only"`. A value import from a server-only module
 * here would 500 every page in the group.
 */

/* ------------------------------------------------------------------ upload */

type UploadState = { busy: boolean; done: number; total: number; errors: string[] };

const IDLE: UploadState = { busy: false, done: 0, total: 0, errors: [] };

/**
 * Bulk upload.
 *
 * Files go one request at a time rather than in one multipart body: the upload
 * route already exists, already enforces `media.manage`, the type allow-list
 * and the size ceiling, and already writes its own audit row. Sequential also
 * means one rejected file reports itself by name and the other nineteen still
 * land, which a single all-or-nothing request cannot do.
 */
export function MediaUploader({ folder }: { folder: string }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<UploadState>(IDLE);
  const [dragging, setDragging] = useState(false);
  const [target, setTarget] = useState(folder);

  const upload = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) return;

      setState({ busy: true, done: 0, total: list.length, errors: [] });
      const errors: string[] = [];
      let done = 0;

      for (const file of list) {
        const body = new FormData();
        body.append("file", file);
        body.append("folder", target.trim() || "general");
        try {
          const response = await fetch("/admin/api/assets/upload", {
            method: "POST",
            body,
            cache: "no-store",
            credentials: "same-origin",
          });
          if (!response.ok) {
            const payload = (await response.json().catch(() => null)) as { error?: string } | null;
            throw new Error(payload?.error ?? `Upload failed (${response.status}).`);
          }
          done += 1;
        } catch (error) {
          errors.push(`${file.name}: ${error instanceof Error ? error.message : "upload failed"}`);
        }
        setState((previous) => ({ ...previous, done, errors: [...errors] }));
      }

      setState({ busy: false, done, total: list.length, errors });
      if (done > 0) router.refresh();
    },
    [router, target],
  );

  return (
    <div
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        if (event.dataTransfer.files.length > 0) void upload(event.dataTransfer.files);
      }}
      className="rounded-[var(--ac-radius)] border border-dashed p-4"
      style={{
        borderColor: dragging ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
        background: dragging ? "var(--ac-azure-50)" : "var(--ac-surface)",
      }}
    >
      <input
        ref={inputRef}
        type="file"
        multiple
        className="hidden"
        accept="image/jpeg,image/png,image/webp,image/gif,image/avif,application/pdf"
        onChange={(event) => {
          if (event.target.files && event.target.files.length > 0) void upload(event.target.files);
          event.target.value = "";
        }}
      />

      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1">
          <p
            className="flex items-center gap-2 font-semibold"
            style={{ color: "var(--ac-ink)", fontSize: "var(--ac-text-base)" }}
          >
            <Upload aria-hidden style={{ width: 16, height: 16 }} /> Drop files here, or choose them
          </p>
          <p className="mt-1" style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-xs)" }}>
            JPEG, PNG, WebP, GIF, AVIF or PDF. Add alt text to each image afterwards — an image
            published without it is unreadable to a screen reader and invisible to image search.
          </p>
        </div>

        <label className="flex items-center gap-2" style={{ fontSize: "var(--ac-text-xs)" }}>
          <span className="ac-section">Folder</span>
          <input
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            placeholder="general"
            aria-label="Upload into folder"
            className="h-9 rounded-[var(--ac-radius-sm)] border px-2"
            style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)", minWidth: "8rem" }}
          />
        </label>

        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={state.busy}
          className="h-9 shrink-0 rounded-[var(--ac-radius-sm)] border px-3 font-semibold disabled:opacity-50"
          style={{
            borderColor: "var(--ac-line-strong)",
            color: "var(--ac-navy-700)",
            background: "var(--ac-surface)",
            fontSize: "var(--ac-text-sm)",
          }}
        >
          Choose files
        </button>
      </div>

      {state.total > 0 && (
        <p className="mt-3 ac-num" style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-xs)" }} aria-live="polite">
          {state.busy ? `Uploading ${state.done + 1} of ${state.total}…` : `Uploaded ${state.done} of ${state.total}.`}
        </p>
      )}

      {state.errors.length > 0 && (
        <ul className="mt-2 space-y-1" style={{ color: "var(--ac-danger)", fontSize: "var(--ac-text-xs)" }}>
          {state.errors.map((error) => (
            <li key={error} className="flex items-start gap-1.5">
              <AlertTriangle aria-hidden style={{ width: 12, height: 12, marginTop: 2, flexShrink: 0 }} />
              <span>{error}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------- alt */

/**
 * The alt-text cell.
 *
 * Reads as text until clicked, so a table of fifty rows is readable. The
 * refusal from the server is shown in place rather than swallowed — the
 * compare-and-swap in the action refuses a stale edit, and a cell that
 * silently reverted would look like a click that never registered.
 */
export function AltTextCell({
  id,
  filename,
  value,
  required,
}: {
  id: string;
  filename: string;
  value: string | null;
  required: boolean;
}) {
  const router = useRouter();
  const [current, setCurrent] = useState(value ?? "");
  const [draft, setDraft] = useState(value ?? "");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const commit = () => {
    const next = draft.trim();
    setEditing(false);
    if (next === current.trim()) return;

    startTransition(async () => {
      const body = new FormData();
      body.set("id", id);
      body.set("altText", next);
      const result: MediaActionResult = await saveAltTextAction(body);
      if (result.ok) {
        setCurrent(next);
        setError(null);
        router.refresh();
      } else {
        setDraft(current);
        setError(result.error);
      }
    });
  };

  if (editing) {
    return (
      <span className="flex flex-col gap-1">
        <input
          autoFocus
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            }
            if (event.key === "Escape") {
              event.preventDefault();
              setDraft(current);
              setEditing(false);
            }
          }}
          aria-label={`Alt text for ${filename}`}
          maxLength={500}
          className="w-full rounded-[var(--ac-radius-sm)] border px-2 py-1"
          style={{ borderColor: "var(--ac-navy-500)", background: "var(--ac-surface)", color: "var(--ac-ink)", fontSize: "var(--ac-text-sm)" }}
        />
      </span>
    );
  }

  return (
    <span className="flex flex-col gap-0.5">
      <button
        type="button"
        onClick={() => {
          setDraft(current);
          setEditing(true);
        }}
        disabled={pending}
        className="w-full truncate text-left"
        style={{
          color: current ? "var(--ac-ink)" : required ? "var(--ac-danger)" : "var(--ac-ink-3)",
          fontSize: "var(--ac-text-sm)",
          fontWeight: current ? 400 : 600,
        }}
        title={current || "No alt text"}
      >
        {pending ? "Saving…" : current || (required ? "Add alt text" : "—")}
      </button>
      {error && (
        <span style={{ color: "var(--ac-danger)", fontSize: "var(--ac-text-xs)" }} role="alert">
          {error}
        </span>
      )}
    </span>
  );
}

/* ---------------------------------------------------------------- delete */

/**
 * Delete one unreferenced asset.
 *
 * The dialog spells out what "unreferenced" does not cover, because that is
 * the sentence that stops somebody deleting a hero image that is referenced
 * only from a JSON content file.
 */
export function DeleteAssetButton({
  id,
  filename,
  unscanned,
  referencedInText,
}: {
  id: string;
  filename: string;
  unscanned: readonly string[];
  referencedInText: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();

  if (done) {
    return (
      <span className="inline-flex items-center gap-1" style={{ color: "var(--ac-ok)", fontSize: "var(--ac-text-xs)" }}>
        <Check aria-hidden style={{ width: 12, height: 12 }} /> Deleted
      </span>
    );
  }

  const detail = referencedInText
    ? `This file's key appears in page or post body text, so something is almost certainly showing it. Deleting it will break that page.`
    : `Nothing in the database points at ${filename}. That is not the same as unused — these are not checked: ${unscanned.join("; ")}.`;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={pending}
        aria-label={`Delete ${filename}`}
        className="inline-flex items-center gap-1 rounded-[var(--ac-radius-sm)] border px-2 py-1 disabled:opacity-50"
        style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-danger)", background: "var(--ac-surface)", fontSize: "var(--ac-text-xs)" }}
      >
        <Trash2 aria-hidden style={{ width: 12, height: 12 }} /> Delete
      </button>

      <ReasonDialog
        open={open}
        title={`Delete ${filename}`}
        detail={detail}
        confirmLabel="Delete this file"
        requireTyped="DELETE"
        tone="danger"
        error={error}
        busy={pending}
        onCancel={() => {
          setOpen(false);
          setError(null);
        }}
        onConfirm={(reason) =>
          new Promise<void>((resolve) => {
            startTransition(async () => {
              const body = new FormData();
              body.set("id", id);
              body.set("reason", reason);
              body.set("confirm", "DELETE");
              const result: MediaActionResult = await deleteOrphanAssetAction(body);
              if (result.ok) {
                setDone(true);
                setOpen(false);
                setError(null);
                router.refresh();
              } else {
                setError(result.error);
              }
              resolve();
            });
          })
        }
      />
    </>
  );
}
