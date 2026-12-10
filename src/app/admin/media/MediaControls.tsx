"use client";

import { useCallback, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, FolderInput, Minimize2, Trash2, Upload } from "lucide-react";

import { HEAVY_BYTES, HEAVY_WIDTH, formatBytes, type MediaActionResult } from "@/lib/media/assets";

import { useLedgerSelection } from "../_ui/LedgerSelection";
import { ReasonDialog } from "../_ui/ReasonDialog";
import { deleteOrphanAssetAction, moveAssetsAction, reoptimiseAssetsAction, saveAltTextAction } from "./actions";

/**
 * The things on this page a server component cannot do.
 *
 * It value-imports only from `./actions` (a `"use server"` module, which is an
 * RPC boundary and safe) and from `@/lib/media/assets`, which is pure and
 * carries no `import "server-only"`. A value import from a server-only module
 * here would 500 every page in the group.
 */

/* ------------------------------------------------------------------ upload */

type UploadState = { busy: boolean; done: number; total: number; errors: string[]; notes: string[] };

const IDLE: UploadState = { busy: false, done: 0, total: 0, errors: [], notes: [] };

/** A chosen file waiting for its alt text. */
type Staged = { file: File; alt: string };

const isImage = (file: File) => file.type.startsWith("image/");

/**
 * Bulk upload.
 *
 * Files go one request at a time rather than in one multipart body: the upload
 * route already exists, already enforces `media.manage`, the type allow-list
 * and the size ceiling, and already writes its own audit row. Sequential also
 * means one rejected file reports itself by name and the other nineteen still
 * land, which a single all-or-nothing request cannot do.
 *
 * Chosen images wait in a list until each has alt text — the route refuses an
 * image without — and a file the route re-encoded says so by name.
 */
export function MediaUploader({ folder }: { folder: string }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<UploadState>(IDLE);
  const [dragging, setDragging] = useState(false);
  const [target, setTarget] = useState(folder);
  const [staged, setStaged] = useState<Staged[]>([]);

  const upload = useCallback(
    async (list: Staged[]) => {
      if (list.length === 0) return;

      setStaged([]);
      setState({ busy: true, done: 0, total: list.length, errors: [], notes: [] });
      const errors: string[] = [];
      const notes: string[] = [];
      let done = 0;

      for (const { file, alt } of list) {
        const body = new FormData();
        body.append("file", file);
        body.append("folder", target.trim() || "general");
        body.append("altText", alt.trim());
        try {
          const response = await fetch("/admin/api/assets/upload", {
            method: "POST",
            body,
            cache: "no-store",
            credentials: "same-origin",
          });
          const payload = (await response.json().catch(() => null)) as {
            error?: string;
            asset?: { sizeBytes?: number };
            optimisedFrom?: { bytes: number } | null;
            note?: string;
          } | null;
          if (!response.ok) throw new Error(payload?.error ?? `Upload failed (${response.status}).`);
          done += 1;
          if (payload?.note) notes.push(payload.note);
          if (payload?.optimisedFrom && typeof payload.asset?.sizeBytes === "number") {
            notes.push(
              `${file.name} was over budget, so it was stored as WebP: ${formatBytes(payload.optimisedFrom.bytes)} → ${formatBytes(payload.asset.sizeBytes)}.`,
            );
          }
        } catch (error) {
          errors.push(`${file.name}: ${error instanceof Error ? error.message : "upload failed"}`);
        }
        setState((previous) => ({ ...previous, done, errors: [...errors], notes: [...notes] }));
      }

      setState({ busy: false, done, total: list.length, errors, notes });
      if (done > 0) router.refresh();
    },
    [router, target],
  );

  // Nothing to describe (PDFs only) goes straight up, as before.
  const choose = (files: FileList) => {
    const list = Array.from(files, (file) => ({ file, alt: "" }));
    if (list.some(({ file }) => isImage(file))) setStaged(list);
    else void upload(list);
  };
  const ready = staged.every(({ file, alt }) => !isImage(file) || alt.trim().length > 0);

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
        if (event.dataTransfer.files.length > 0) choose(event.dataTransfer.files);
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
          if (event.target.files && event.target.files.length > 0) choose(event.target.files);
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
            JPEG, PNG, WebP, GIF, AVIF or PDF. Each image asks for alt text before it uploads —
            one published without it is unreadable to a screen reader and invisible to image
            search. Images over {formatBytes(HEAVY_BYTES)} or {HEAVY_WIDTH} pixels wide are stored
            as a smaller WebP.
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

      {staged.length > 0 && (
        <form
          className="mt-3 space-y-2 border-t pt-3"
          style={{ borderColor: "var(--ac-line)" }}
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) void upload(staged);
          }}
        >
          <p style={{ color: "var(--ac-ink)", fontWeight: 600, fontSize: "var(--ac-text-sm)" }}>
            Describe each image: what it shows, and why it is on the page.
          </p>
          <ul className="space-y-2">
            {staged.map(({ file, alt }, index) => (
              <li key={`${index}-${file.name}`}>
                {isImage(file) ? (
                  <label className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
                    <span className="min-w-0 truncate sm:w-48" style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-xs)" }}>
                      Alt text for {file.name}
                    </span>
                    <input
                      required
                      maxLength={500}
                      value={alt}
                      onChange={(event) => {
                        const next = event.target.value;
                        setStaged((previous) => previous.map((entry, at) => (at === index ? { ...entry, alt: next } : entry)));
                      }}
                      className="h-9 min-w-0 flex-1 rounded-[var(--ac-radius-sm)] border px-2"
                      style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)", fontSize: "var(--ac-text-sm)" }}
                    />
                  </label>
                ) : (
                  <p style={{ color: "var(--ac-ink-3)", fontSize: "var(--ac-text-xs)" }}>
                    {file.name} — not an image, so no alt text.
                  </p>
                )}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={!ready || state.busy}
              className="h-9 rounded-[var(--ac-radius-sm)] px-3 font-semibold disabled:opacity-50"
              style={{ background: "var(--ac-navy-500)", color: "var(--ac-surface)", fontSize: "var(--ac-text-sm)" }}
            >
              Upload {staged.length} {staged.length === 1 ? "file" : "files"}
            </button>
            <button
              type="button"
              onClick={() => setStaged([])}
              className="h-9 rounded-[var(--ac-radius-sm)] border px-3 font-semibold"
              style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-navy-700)", background: "var(--ac-surface)", fontSize: "var(--ac-text-sm)" }}
            >
              Cancel
            </button>
            {!ready && (
              <span style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-xs)" }}>
                Every image needs alt text before anything uploads.
              </span>
            )}
          </div>
        </form>
      )}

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

      {state.notes.length > 0 && (
        <ul className="mt-2 space-y-1" style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-xs)" }}>
          {state.notes.map((note) => (
            <li key={note}>{note}</li>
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
    ? `This file's key appears in page or post body text, or in a JSON page file, so something is almost certainly showing it. Deleting it will break that page.`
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

/* ------------------------------------------------- re-optimise and move */

type Outcome = { ok: boolean; text: string; lines: string[] };

function outcomeOf(result: MediaActionResult & { lines?: string[] }): Outcome {
  return { ok: result.ok, text: result.ok ? result.message : result.error, lines: result.lines ?? [] };
}

const BUTTON_STYLE = {
  borderColor: "var(--ac-line-strong)",
  color: "var(--ac-navy-700)",
  background: "var(--ac-surface)",
  fontSize: "var(--ac-text-sm)",
} as const;

/**
 * One flagged image's button. The list is not refreshed afterwards: the image
 * would drop out of the Oversized view and take its before/after sizes with it.
 */
export function ReoptimiseButton({ id, filename }: { id: string; filename: string }) {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <span className="flex flex-col gap-1">
      <button
        type="button"
        disabled={pending || outcome?.ok === true}
        aria-label={`Re-optimise ${filename}`}
        onClick={() =>
          startTransition(async () => {
            const body = new FormData();
            body.append("id", id);
            setOutcome(outcomeOf(await reoptimiseAssetsAction(body)));
          })
        }
        className="inline-flex min-h-11 items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 font-semibold disabled:opacity-50"
        style={BUTTON_STYLE}
      >
        <Minimize2 aria-hidden style={{ width: 14, height: 14 }} /> {pending ? "Working…" : outcome?.ok ? "Done" : "Re-optimise"}
      </button>
      {outcome && (
        <span role="status" style={{ color: outcome.ok ? "var(--ac-ok)" : "var(--ac-danger)", fontSize: "var(--ac-text-xs)" }}>
          {/* The per-file line carries the before → after sizes. */}
          {outcome.lines[0] ?? outcome.text}
        </span>
      )}
    </span>
  );
}

/**
 * What to do with the ticked rows: re-optimise them (Oversized view) or move
 * them to a folder. One ticked row is the single-file case.
 *
 * "Select all matching" cannot be resolved from here, so a batch is the rows
 * ticked on this page, and the bar says so.
 */
export function MediaBulkBar({ view, folders }: { view: string; folders: readonly string[] }) {
  const router = useRouter();
  const selection = useLedgerSelection();
  const [folder, setFolder] = useState("");
  const [moveOpen, setMoveOpen] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [pending, startTransition] = useTransition();

  if (!selection) return null;
  const { selection: state, pageIds } = selection;
  const ids =
    state.mode === "ids"
      ? state.ids
      : state.mode === "matching"
        ? pageIds.filter((id) => !state.excluded.includes(id))
        : [];
  if (ids.length === 0 && !outcome) return null;

  const finish = (result: Outcome) => {
    setOutcome(result);
    if (result.ok) {
      selection.clear();
      router.refresh();
    }
  };

  const plural = ids.length === 1 ? "file" : "files";

  return (
    <div className="border-b px-3 py-2" style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}>
      {ids.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="ac-num" style={{ color: "var(--ac-ink)", fontWeight: 600, fontSize: "var(--ac-text-sm)" }}>
            {ids.length} {plural} selected
            {state.mode === "matching" ? " (this page only)" : ""}
          </span>

          {view === "heavy" && (
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                startTransition(async () => {
                  const body = new FormData();
                  for (const id of ids) body.append("id", id);
                  finish(outcomeOf(await reoptimiseAssetsAction(body)));
                })
              }
              className="inline-flex min-h-11 items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 font-semibold disabled:opacity-50"
              style={BUTTON_STYLE}
            >
              <Minimize2 aria-hidden style={{ width: 14, height: 14 }} /> Re-optimise {ids.length} {plural}
            </button>
          )}

          <label className="flex items-center gap-2" style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}>
            Move to folder
            <input
              value={folder}
              onChange={(event) => setFolder(event.target.value)}
              list="media-folder-names"
              placeholder="e.g. blog"
              maxLength={60}
              className="min-h-11 rounded-[var(--ac-radius-sm)] border px-2"
              style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)", minWidth: "9rem" }}
            />
            <datalist id="media-folder-names">
              {folders.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </label>
          <button
            type="button"
            disabled={pending || folder.trim().length === 0}
            onClick={() => {
              setDialogError(null);
              setMoveOpen(true);
            }}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 font-semibold disabled:opacity-50"
            style={BUTTON_STYLE}
          >
            <FolderInput aria-hidden style={{ width: 14, height: 14 }} /> Move
          </button>

          <button
            type="button"
            onClick={() => selection.clear()}
            className="min-h-11 rounded-[var(--ac-radius-sm)] px-3 font-semibold"
            style={{ color: "var(--ac-ink-2)", fontSize: "var(--ac-text-sm)" }}
          >
            Clear
          </button>
        </div>
      )}

      {outcome && (
        <div role="status" aria-live="polite" className="mt-2" style={{ fontSize: "var(--ac-text-xs)" }}>
          <p style={{ color: outcome.ok ? "var(--ac-ok)" : "var(--ac-danger)", fontWeight: 600 }}>{outcome.text}</p>
          {outcome.lines.length > 0 && (
            <ul className="mt-1 space-y-0.5" style={{ color: "var(--ac-ink-2)" }}>
              {outcome.lines.map((line, index) => (
                <li key={`${index}-${line}`}>{line}</li>
              ))}
            </ul>
          )}
          <button
            type="button"
            onClick={() => setOutcome(null)}
            className="mt-1 min-h-11 font-semibold"
            style={{ color: "var(--ac-navy-700)", fontSize: "var(--ac-text-xs)" }}
          >
            Dismiss
          </button>
        </div>
      )}

      <ReasonDialog
        open={moveOpen}
        title={`Move ${ids.length} ${plural} to ${folder.trim() || "a folder"}`}
        detail={
          "Each file gets a new address in that folder, and saved photo and link fields that copy its address are updated. " +
          "A file is not moved when its address is written into page text, a JSON page file or the site's code — those are not rewritten from here — " +
          "or when the page files could not be searched. The old address keeps working, so cached pages and e-mails already sent still show the file."
        }
        confirmLabel="Move"
        tone="normal"
        error={dialogError}
        busy={pending}
        onCancel={() => setMoveOpen(false)}
        onConfirm={(reason) =>
          new Promise<void>((resolve) => {
            startTransition(async () => {
              const body = new FormData();
              for (const id of ids) body.append("id", id);
              body.set("folder", folder);
              body.set("reason", reason);
              const result = outcomeOf(await moveAssetsAction(body));
              // A refusal before any file was looked at belongs in the dialog; per-file answers below the bar.
              if (!result.ok && result.lines.length === 0) {
                setDialogError(result.text);
              } else {
                setMoveOpen(false);
                finish(result);
              }
              resolve();
            });
          })
        }
      />
    </div>
  );
}
