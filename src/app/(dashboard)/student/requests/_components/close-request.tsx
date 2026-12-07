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
        <details className="mt-2 min-w-0">
          <summary
            className="flex min-h-11 cursor-pointer list-none items-center text-[length:var(--ac-text-sm)] font-semibold underline underline-offset-[3px] [&::-webkit-details-marker]:hidden"
            style={{ color: "var(--ac-navy-500)" }}
          >
            Close this request
          </summary>
          <p className="mt-1 max-w-[62ch] text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            Tutors stop seeing it, and any proposal still waiting on you for it closes too.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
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
          {error && <InlineError className="mt-2">{error}</InlineError>}
        </details>
      )}
      {done && <Toast message={done} onDone={() => setDone(null)} />}
    </>
  );
}
