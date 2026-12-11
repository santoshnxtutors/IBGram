"use client";

import { useState } from "react";

import { InlineError, Toast, studentButton } from "@/components/student";

import { closeStudentRequest } from "../actions";

/**
 * "Close this request", with the two reasons that are not the same event.
 *
 * Rendered on EVERY row, open or not, and only the control is conditional. A
 * successful close revalidates the page and flips this row to closed in the
 * same beat; a component mounted only for open rows would unmount and take
 * its confirmation with it before anyone read it.
 *
 * A `<details>` rather than a confirm dialog: closing takes the request out of
 * every tutor's feed and cannot be undone, so it is one deliberate step away,
 * and the native disclosure needs no state and traps no focus.
 */
export function CloseRequest({ requestId, open }: { requestId: string; open: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function close(outcome: "found-elsewhere" | "withdrawn") {
    setBusy(true);
    setError(null);
    const result = await closeStudentRequest({ requestId, outcome }).catch(() => null);
    setBusy(false);
    if (!result) setError("We could not reach our server, so the request is still open. Please try again.");
    else if (!result.ok) setError(result.error);
    else setDone(result.message);
  }

  return (
    <>
      {open && (
        <details className="min-w-0 border-t border-[var(--ac-line)] pt-1">
          <summary {...studentButton("quiet", "cursor-pointer list-none [&::-webkit-details-marker]:hidden")}>
            Close this request
          </summary>
          <div className="mt-1 min-w-0 rounded-[var(--ac-radius-sm)] p-4" style={{ background: "var(--ac-surface-2)" }}>
            <p className="max-w-[62ch] text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
              Tutors stop seeing it, and any proposal still waiting on you for it closes too. This can&apos;t be
              undone.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void close("found-elsewhere")}
                {...studentButton("ghost")}
              >
                I found a tutor elsewhere
              </button>
              <button type="button" disabled={busy} onClick={() => void close("withdrawn")} {...studentButton("ghost")}>
                We no longer need one
              </button>
            </div>
            {error && <InlineError className="mt-3">{error}</InlineError>}
          </div>
        </details>
      )}
      {done && <Toast message={done} onDone={() => setDone(null)} />}
    </>
  );
}
