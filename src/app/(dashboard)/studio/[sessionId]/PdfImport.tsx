"use client";

import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { FileUp, X } from "lucide-react";

import { UNREADABLE, countPdfPages } from "./pdf-pages";

/**
 * "PDF": a worksheet or a past paper onto the board, to write on.
 *
 * The tutor picks the file, sees its name and how many pages it has, and
 * chooses: a board page for each of its pages, or all of them down one long
 * page. Drawing the pages and sending them is the board's (`Board.tsx`); this
 * is the asking, the progress and the answer.
 */

export type Layout = "pages" | "scroll";

/**
 * Put the file on the board. Calls `onPage` as each page is drawn, and
 * resolves with what to tell the tutor. Rejects with a sentence for them, or,
 * once `signal` is aborted, with its reason, having added nothing.
 */
export type ImportPdf = (
  file: File,
  layout: Layout,
  signal: AbortSignal,
  onPage: (page: number, of: number) => void,
) => Promise<string>;

const STOPPED = "Import stopped. Nothing was added.";

type Step =
  | { kind: "closed" }
  | { kind: "reading"; file: File }
  | { kind: "choose"; file: File; count: number }
  | { kind: "adding"; file: File; page: number; of: number; stopping: boolean }
  | { kind: "said"; text: string; failed: boolean };

const sentence = (error: unknown) => (error instanceof Error && error.message ? error.message : UNREADABLE);

export function PdfImport({ onImport, disabled = false }: { onImport: ImportPdf; disabled?: boolean }) {
  const [step, setStep] = useState<Step>({ kind: "closed" });
  const [layout, setLayout] = useState<Layout>("pages");
  const box = useRef<HTMLDivElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  /** What is under way: reading the file, or putting it on the board. */
  const work = useRef<AbortController | null>(null);
  const dialogId = useId();
  const open = step.kind !== "closed";
  const busy = step.kind === "adding";

  // It stops with the board.
  useEffect(() => () => work.current?.abort(), []);

  const close = () => {
    work.current?.abort();
    work.current = null;
    setStep({ kind: "closed" });
    chip.current?.focus();
  };

  // In at the first thing to press, and closed by a press anywhere else, except while pages are going on.
  const kind = step.kind;
  useEffect(() => {
    if (kind === "closed" || kind === "adding") return;
    dialog.current?.querySelector<HTMLElement>("input:checked, button")?.focus();
    const away = (event: Event) => {
      if (box.current?.contains(event.target as Node)) return;
      work.current?.abort();
      work.current = null;
      setStep({ kind: "closed" });
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [kind]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !open) return;
    // Here and no further: the classroom's own Escape leaves the full board.
    event.stopPropagation();
    if (!busy) close();
  };

  const read = async (file: File) => {
    work.current?.abort();
    const reading = new AbortController();
    work.current = reading;
    setStep({ kind: "reading", file });
    try {
      const count = await countPdfPages(file, reading.signal);
      if (reading.signal.aborted) return;
      setLayout("pages");
      setStep({ kind: "choose", file, count });
    } catch (error) {
      if (!reading.signal.aborted) setStep({ kind: "said", text: sentence(error), failed: true });
    } finally {
      if (work.current === reading) work.current = null;
    }
  };

  const start = async (file: File) => {
    const adding = new AbortController();
    work.current = adding;
    setStep({ kind: "adding", file, page: 0, of: 0, stopping: false });
    try {
      const text = await onImport(file, layout, adding.signal, (page, of) => {
        if (!adding.signal.aborted) setStep({ kind: "adding", file, page, of, stopping: false });
      });
      // Pages already on the board when Cancel came are said as added: they are.
      setStep({ kind: "said", text, failed: false });
    } catch (error) {
      setStep(adding.signal.aborted ? { kind: "said", text: STOPPED, failed: false } : { kind: "said", text: sentence(error), failed: true });
    } finally {
      if (work.current === adding) work.current = null;
    }
  };

  const stop = () => {
    work.current?.abort();
    // From the step as it is, not as this render saw it: the import may have finished in between.
    setStep((now) => (now.kind === "adding" ? { ...now, stopping: true } : now));
  };

  const action =
    "inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold";
  const quiet = { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" };

  return (
    <div ref={box} className="relative shrink-0" onKeyDown={onKeyDown}>
      <button
        ref={chip}
        type="button"
        disabled={disabled}
        onClick={() => {
          if (busy) return;
          picker.current?.click();
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        title="Put a PDF on the board to write on"
        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-2.5 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-40"
        style={
          open
            ? { borderColor: "var(--ac-navy-500)", background: "var(--ac-navy-50)", color: "var(--ac-navy-700)" }
            : { borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }
        }
      >
        <FileUp aria-hidden size={16} />
        PDF
      </button>
      <input
        ref={picker}
        type="file"
        accept="application/pdf,.pdf"
        aria-label="Choose a PDF"
        tabIndex={-1}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Or picking the same file again would not count as a change.
          event.target.value = "";
          if (file) void read(file);
        }}
      />

      {open && (
        <div
          ref={dialog}
          id={dialogId}
          role="dialog"
          aria-label="Put a PDF on the board"
          className="absolute right-0 top-full z-30 mt-1 flex w-[min(22rem,calc(100vw-1.5rem))] flex-col gap-3 rounded-[var(--ac-radius)] border p-3 shadow-xl"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
        >
          {step.kind === "reading" && (
            <p role="status" className="text-[length:var(--ac-text-sm)]">
              Reading {step.file.name}…
            </p>
          )}

          {step.kind === "choose" && (
            <form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void start(step.file);
              }}
            >
              <div className="min-w-0">
                <p className="truncate text-[length:var(--ac-text-sm)] font-semibold" title={step.file.name}>
                  {step.file.name}
                </p>
                <p className="ac-num text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
                  {step.count === 1 ? "1 page" : `${step.count} pages`}
                </p>
              </div>
              <fieldset className="flex flex-col gap-1">
                <legend className="mb-1 text-[length:var(--ac-text-xs)] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
                  How should it go on the board?
                </legend>
                {(
                  [
                    ["pages", "Each page on its own board page"],
                    ["scroll", "All pages on one long page"],
                  ] as const
                ).map(([value, label]) => (
                  <label key={value} className="flex min-h-11 cursor-pointer items-center gap-2 text-[length:var(--ac-text-sm)]">
                    <input
                      type="radio"
                      name={`${dialogId}-layout`}
                      value={value}
                      checked={layout === value}
                      onChange={() => setLayout(value)}
                      className="size-4 shrink-0"
                    />
                    {label}
                  </label>
                ))}
              </fieldset>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={close} className={action} style={quiet}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className={action}
                  style={{ borderColor: "var(--ac-navy-500)", background: "var(--ac-navy-500)", color: "#fff" }}
                >
                  <FileUp aria-hidden size={16} />
                  Import
                </button>
              </div>
            </form>
          )}

          {step.kind === "adding" && (
            <div className="flex items-center gap-2">
              <p role="status" className="ac-num min-w-0 flex-1 text-[length:var(--ac-text-sm)]">
                {step.stopping
                  ? "Stopping…"
                  : step.page > 0
                    ? `Adding page ${step.page} of ${step.of}…`
                    : `Opening ${step.file.name}…`}
              </p>
              <button type="button" onClick={stop} disabled={step.stopping} className={`${action} disabled:opacity-40`} style={quiet}>
                Cancel
              </button>
            </div>
          )}

          {step.kind === "said" && (
            <div className="flex items-start gap-2">
              <p
                role={step.failed ? "alert" : "status"}
                className="min-w-0 flex-1 text-[length:var(--ac-text-sm)]"
                style={{ color: step.failed ? "var(--ac-danger)" : "var(--ac-ink)" }}
              >
                {step.text}
              </p>
              <button
                type="button"
                onClick={close}
                aria-label="Close"
                className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--ac-radius-sm)]"
                style={{ color: "var(--ac-ink-2)" }}
              >
                <X aria-hidden size={18} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
