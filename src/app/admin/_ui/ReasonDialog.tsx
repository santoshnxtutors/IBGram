"use client";

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

/**
 * False while server-rendering, true on the client — without a state update in
 * an effect, which `react-hooks/set-state-in-effect` rightly refuses and which
 * also costs an extra render. Same approach as the density toggle, whose
 * `useState(localStorage…)` version caused a hydration mismatch.
 */
const NO_OP_SUBSCRIBE = () => () => {};
function useIsClient(): boolean {
  return useSyncExternalStore(
    NO_OP_SUBSCRIBE,
    () => true,
    () => false,
  );
}

/**
 * The step-up gate for privileged actions: a typed reason plus an explicit
 * confirm.
 *
 * This is what stands in for fresh-2FA, since OTP/authenticator was cut from
 * scope. The reason is not decoration — the server refuses the request without
 * one (`requireConfirmed` rejects anything under 8 characters) and `mutate()`
 * writes it verbatim onto the audit row. So the dialog enforces the same floor
 * the server does, and says why, rather than letting someone type "x" and meet
 * a 422 they cannot interpret.
 *
 * Portalled to <body> and marked `.ac-overlay`, because the design tokens are
 * defined on `:root` and a portalled subtree sits outside `.admin-ui` — the
 * mistake that once rendered the command palette fully transparent.
 */

export type ReasonDialogProps = {
  open: boolean;
  /** Short, specific, and names the subject: "Delete Priya Shah's account". */
  title: string;
  /** What will happen. Write the consequence, not reassurance. */
  detail?: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: (reason: string) => void | Promise<void>;
  tone?: "danger" | "normal";
  /**
   * For irreversible actions, a word the person must type exactly (e.g.
   * "DELETE"). Separate from the reason: one proves intent, the other
   * explains it.
   */
  requireTyped?: string;
  /** Server-side failure to show inside the dialog, so context is not lost. */
  error?: string | null;
  busy?: boolean;
};

/** Matches `requireConfirmed` in _lib/access.ts. Keep the two in step. */
export const MIN_REASON_LENGTH = 8;

export function ReasonDialog({
  open,
  title,
  detail,
  confirmLabel,
  onCancel,
  onConfirm,
  tone = "danger",
  requireTyped,
  error,
  busy = false,
}: ReasonDialogProps) {
  const [reason, setReason] = useState("");
  const [typed, setTyped] = useState("");
  const [wasOpen, setWasOpen] = useState(open);
  const reasonRef = useRef<HTMLTextAreaElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const detailId = useId();
  const hintId = useId();

  // createPortal needs a DOM, and the first client render must agree with the
  // server's (which rendered nothing).
  const mounted = useIsClient();

  // Clear on open, during render rather than in an effect: a reason typed for
  // the last action must never be submitted against a different subject, and
  // this is React's documented way to adjust state when a prop changes.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setReason("");
      setTyped("");
    }
  }

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => reasonRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  // The page behind a modal must not scroll.
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  const reasonOk = reason.trim().length >= MIN_REASON_LENGTH;
  const typedOk = !requireTyped || typed === requireTyped;
  const canConfirm = reasonOk && typedOk && !busy;

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Escape" && !busy) {
        event.stopPropagation();
        onCancel();
        return;
      }
      // Keep focus inside the dialog: Tab out of a modal and you are tabbing
      // through the page you cannot see.
      if (event.key !== "Tab") return;
      const focusables = panelRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), textarea, input, [href], [tabindex]:not([tabindex="-1"])',
      );
      if (!focusables || focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    },
    [busy, onCancel],
  );

  if (!open || !mounted) return null;

  const accent = tone === "danger" ? "var(--ac-danger)" : "var(--ac-navy-500)";

  return createPortal(
    <div
      className="ac-overlay fixed inset-0 z-[70] flex items-end justify-center p-0 sm:items-center sm:p-4"
      onKeyDown={handleKeyDown}
    >
      <button
        type="button"
        aria-label="Cancel"
        tabIndex={-1}
        onClick={() => !busy && onCancel()}
        className="absolute inset-0 cursor-default"
        style={{ background: "var(--ac-scrim)" }}
      />

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={detail ? detailId : undefined}
        className="relative w-full max-w-lg overflow-hidden rounded-t-[var(--ac-radius)] sm:rounded-[var(--ac-radius)]"
        style={{
          background: "var(--ac-surface)",
          boxShadow: "var(--ac-shadow-overlay)",
          borderTop: `3px solid ${accent}`,
        }}
      >
        <div className="px-4 pt-4 sm:px-5">
          <h2
            id={titleId}
            className="font-semibold"
            style={{ fontSize: "var(--ac-text-lg)", color: "var(--ac-ink)" }}
          >
            {title}
          </h2>
          {detail && (
            <p
              id={detailId}
              className="mt-1"
              style={{ fontSize: "var(--ac-text-sm)", color: "var(--ac-ink-2)" }}
            >
              {detail}
            </p>
          )}
        </div>

        <div className="space-y-3 px-4 py-4 sm:px-5">
          <label className="block">
            <span
              className="mb-1 block font-semibold"
              style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}
            >
              Why are you doing this?
            </span>
            <textarea
              ref={reasonRef}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              rows={3}
              disabled={busy}
              aria-describedby={hintId}
              aria-invalid={reason.length > 0 && !reasonOk}
              placeholder="Parent asked us to close the account on 9 Nov — ticket 412."
              className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2"
              style={{
                borderColor: "var(--ac-line-strong)",
                background: "var(--ac-surface)",
                color: "var(--ac-ink)",
                fontSize: "var(--ac-text-sm)",
              }}
            />
            <span
              id={hintId}
              className="mt-1 block"
              style={{
                fontSize: "var(--ac-text-xs)",
                color: reasonOk || reason.length === 0 ? "var(--ac-ink-3)" : "var(--ac-danger)",
              }}
            >
              {reasonOk || reason.length === 0
                ? "Saved to the audit trail against your name. Write it for whoever reads this in six months."
                : `${MIN_REASON_LENGTH - reason.trim().length} more character${
                    MIN_REASON_LENGTH - reason.trim().length === 1 ? "" : "s"
                  } — a sentence, not a word.`}
            </span>
          </label>

          {requireTyped && (
            <label className="block">
              <span
                className="mb-1 block font-semibold"
                style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-2)" }}
              >
                Type <code style={{ color: accent }}>{requireTyped}</code> to confirm
              </span>
              <input
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={typed.length > 0 && !typedOk}
                className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2 font-mono"
                style={{
                  borderColor: typedOk && typed ? accent : "var(--ac-line-strong)",
                  background: "var(--ac-surface)",
                  color: "var(--ac-ink)",
                  fontSize: "var(--ac-text-sm)",
                }}
              />
            </label>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-[var(--ac-radius-sm)] px-3 py-2 font-semibold"
              style={{
                background: "var(--ac-danger-50)",
                color: "var(--ac-danger)",
                fontSize: "var(--ac-text-xs)",
              }}
            >
              {error}
            </p>
          )}
        </div>

        <div
          className="flex flex-wrap justify-end gap-2 border-t px-4 py-3 sm:px-5"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
        >
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-[var(--ac-radius-sm)] border px-4 py-2 font-semibold disabled:opacity-50"
            style={{
              borderColor: "var(--ac-line-strong)",
              color: "var(--ac-ink-2)",
              background: "var(--ac-surface)",
              fontSize: "var(--ac-text-xs)",
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => canConfirm && onConfirm(reason.trim())}
            disabled={!canConfirm}
            className="rounded-[var(--ac-radius-sm)] px-4 py-2 font-bold disabled:opacity-40"
            style={{ background: accent, color: "#ffffff", fontSize: "var(--ac-text-xs)" }}
          >
            {busy ? "Working…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
