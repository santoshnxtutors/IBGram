"use client";

import { useState, useTransition } from "react";

import {
  cancelDemoAction,
  createMeetLinkAction,
  markDemoAttendanceAction,
  rescheduleDemoAction,
  type DemoActionResult,
} from "../_lib/demo-actions";

/**
 * The controls that turn the booked-class ledger into a desk.
 *
 * Four things happen to a demo: it moves, it is called off, it happened (or
 * nobody turned up), and it needs a link. Each is one server action returning
 * `{ ok }` or `{ error }`; none of them throws, so a failure says what went
 * wrong instead of reaching the browser as an opaque digest.
 *
 * The two inputs live behind native `<details>` rather than a modal: the cell
 * is 14rem wide and a reason box open on every row would be a wall, while a
 * dialog needs focus management this does not need. No library either way.
 */

const CONTROL: React.CSSProperties = {
  height: "26px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink-2)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  padding: "0 8px",
  cursor: "pointer",
};

const SUMMARY: React.CSSProperties = { ...CONTROL, display: "inline-flex", alignItems: "center", listStyle: "none" };

const FIELD: React.CSSProperties = {
  height: "26px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-xs)",
  padding: "0 6px",
  maxWidth: "11rem",
};

export function DemoRowActions({
  bookingId,
  isLive,
  hasStarted,
  hasMeetLink,
}: {
  bookingId: string;
  /** Still movable — `requested` or `confirmed`. */
  isLive: boolean;
  /**
   * Whether the class time has passed, decided on the SERVER against the page's
   * `now`. Reading the clock here instead would differ between the server
   * render and hydration and paint the wrong buttons for a moment — this
   * console has shipped that bug twice.
   */
  hasStarted: boolean;
  hasMeetLink: boolean;
}) {
  const [result, setResult] = useState<DemoActionResult | null>(null);
  const [when, setWhen] = useState("");
  const [reason, setReason] = useState("");
  const [pending, startTransition] = useTransition();

  function run(action: (form: FormData) => Promise<DemoActionResult>, entries: Record<string, string>) {
    const form = new FormData();
    for (const [key, value] of Object.entries(entries)) form.append(key, value);
    startTransition(async () => setResult(await action(form)));
  }

  if (!isLive) {
    return <span style={{ fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>Closed</span>;
  }

  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", alignItems: "center", gap: "6px" }}>
      {hasStarted ? (
        <>
          <button
            type="button"
            style={CONTROL}
            disabled={pending}
            onClick={() => run(markDemoAttendanceAction, { id: bookingId, outcome: "completed" })}
            title="The class happened"
          >
            Held
          </button>
          <button
            type="button"
            style={CONTROL}
            disabled={pending}
            onClick={() => run(markDemoAttendanceAction, { id: bookingId, outcome: "no_show" })}
            // Named for what it measures, because a no-show is a quality signal
            // about a tutor or a student and a cancellation is not.
            title="Nobody turned up — recorded separately from a cancellation"
          >
            No-show
          </button>
        </>
      ) : (
        <details>
          <summary style={SUMMARY}>Move</summary>
          <span style={{ display: "inline-flex", gap: "6px", marginTop: "6px" }}>
            <input
              type="datetime-local"
              aria-label="New date and time"
              style={FIELD}
              value={when}
              onChange={(event) => setWhen(event.target.value)}
            />
            <button
              type="button"
              style={CONTROL}
              disabled={pending || !when}
              onClick={() =>
                run(rescheduleDemoAction, {
                  id: bookingId,
                  // Converted to ISO in the BROWSER, exactly as the scheduler
                  // form does it. `datetime-local` has no zone, so sending the
                  // raw string would have the server read an operator's 4pm IST
                  // as 4pm wherever the box happens to be — five and a half
                  // hours out on a UTC VPS.
                  scheduledAt: new Date(when).toISOString(),
                })
              }
            >
              Confirm move
            </button>
          </span>
        </details>
      )}

      <details>
        <summary style={SUMMARY}>Cancel</summary>
        <span style={{ display: "inline-flex", gap: "6px", marginTop: "6px" }}>
          <input
            type="text"
            aria-label="Why it was cancelled"
            placeholder="Why? (required)"
            style={FIELD}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <button
            type="button"
            style={CONTROL}
            disabled={pending || reason.trim().length < 3}
            onClick={() => run(cancelDemoAction, { id: bookingId, reason })}
          >
            Confirm
          </button>
        </span>
      </details>

      {!hasMeetLink && !hasStarted && (
        <button
          type="button"
          style={CONTROL}
          disabled={pending}
          onClick={() => run(createMeetLinkAction, { id: bookingId })}
          title="Create the Google Calendar event and its Meet link"
        >
          Meet link
        </button>
      )}

      {result && (
        <span
          role="status"
          style={{
            fontSize: "var(--ac-text-xs)",
            fontWeight: 600,
            color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
          }}
        >
          {result.ok ? result.message : result.error}
        </span>
      )}
    </span>
  );
}
