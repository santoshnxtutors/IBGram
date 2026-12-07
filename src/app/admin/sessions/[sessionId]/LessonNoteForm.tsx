"use client";

import { useState, useTransition } from "react";

import { saveLessonNoteAction } from "../../_lib/lesson-note-actions";
import type { SessionActionResult } from "../../_lib/sessions-shared";

/**
 * Write up a class, or correct the write-up.
 *
 * ## The layout is the security boundary, visibly
 *
 * The shared fields and the private one are in two labelled groups rather than
 * one column of inputs, and the private group says in so many words who can
 * read it. A tutor deciding what to put in which box is the first and cheapest
 * place that decision can be got right — long before it is a `select` in a
 * loader.
 *
 * ## Imports
 *
 * The action comes from `../../_lib/lesson-note-actions`, a `"use server"`
 * module: Next replaces that with an RPC stub, so nothing it imports —
 * `prisma`, `server-only`, anything — reaches the browser. The type comes from
 * `../../_lib/sessions-shared`, which carries no `server-only`, and as
 * `import type` it is erased anyway. A VALUE import from `../../_lib/sessions`
 * would pull `server-only` into a browser bundle and return HTTP 500 on
 * **every** page under `/admin`, because they share one compilation. That
 * shipped once already.
 */

const FIELD: React.CSSProperties = {
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
  fontSize: "var(--ac-text-xs)",
  padding: "6px 8px",
  width: "100%",
  fontFamily: "inherit",
};

const LABEL: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "3px",
  fontSize: "var(--ac-text-xs)",
  color: "var(--ac-ink-2)",
};

const CONTROL: React.CSSProperties = {
  height: "30px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink-2)",
  fontSize: "var(--ac-text-xs)",
  fontWeight: 600,
  padding: "0 10px",
  cursor: "pointer",
};

const GROUP: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "8px",
  padding: "10px",
  borderRadius: "var(--ac-radius-sm)",
  border: "1px solid var(--ac-line)",
};

export function LessonNoteForm({
  sessionId,
  note,
  enabled,
}: {
  sessionId: string;
  note: {
    topicsCovered: string;
    homework: string | null;
    studentRating: number | null;
    privateNote: string | null;
    sharedWithParent: boolean;
  } | null;
  /** False when the class cannot be written up — cancelled, a no-show, moved. */
  enabled: boolean;
}) {
  const [result, setResult] = useState<SessionActionResult | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  if (!enabled) {
    return (
      <p style={{ marginTop: "8px", fontSize: "var(--ac-text-xs)", color: "var(--ac-ink-3)" }}>
        This class did not go ahead, so there is no lesson to write up. Correct the status or the
        attendance first.
      </p>
    );
  }

  return (
    <div style={{ marginTop: "10px" }}>
      <button type="button" style={CONTROL} onClick={() => setOpen(!open)}>
        {open ? "Close" : note ? "Edit the note" : "Write the note"}
      </button>

      {open ? (
        <form
          action={(form) => startTransition(async () => setResult(await saveLessonNoteAction(form)))}
          style={{ marginTop: "10px", display: "flex", flexDirection: "column", gap: "10px", maxWidth: "46rem" }}
        >
          <input type="hidden" name="sessionId" value={sessionId} />

          <fieldset style={{ ...GROUP, border: "1px solid var(--ac-line-strong)" }}>
            <legend style={{ fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-ink-2)" }}>
              The family can read this
            </legend>

            <label style={LABEL}>
              Topics covered (required)
              <textarea
                name="topicsCovered"
                required
                rows={3}
                defaultValue={note?.topicsCovered ?? ""}
                style={FIELD}
              />
            </label>

            <label style={LABEL}>
              Homework
              <textarea name="homework" rows={2} defaultValue={note?.homework ?? ""} style={FIELD} />
            </label>

            <label style={{ ...LABEL, flexDirection: "row", alignItems: "center", gap: "6px" }}>
              <input
                type="checkbox"
                name="sharedWithParent"
                defaultChecked={note?.sharedWithParent ?? false}
              />
              Share the two fields above with the parent
            </label>
          </fieldset>

          <fieldset style={{ ...GROUP, borderColor: "var(--ac-orange-500)" }}>
            <legend style={{ fontSize: "var(--ac-text-xs)", fontWeight: 600, color: "var(--ac-warn)" }}>
              Operations only — never sent to the student or the parent
            </legend>

            <label style={{ ...LABEL, maxWidth: "12rem" }}>
              Your rating of the student
              <select name="studentRating" defaultValue={note?.studentRating?.toString() ?? ""} style={FIELD}>
                <option value="">Not rated</option>
                {[1, 2, 3, 4, 5].map((score) => (
                  <option key={score} value={score}>
                    {score} / 5
                  </option>
                ))}
              </select>
            </label>

            <label style={LABEL}>
              Private note
              <textarea
                name="privateNote"
                rows={3}
                defaultValue={note?.privateNote ?? ""}
                placeholder="Candid assessment. Stays inside IB Gram."
                style={FIELD}
              />
            </label>
          </fieldset>

          <label style={LABEL}>
            Reason for the audit row
            <input
              type="text"
              name="reason"
              required
              minLength={8}
              placeholder={note ? "Why you are changing it" : "Why you are writing it"}
              style={FIELD}
            />
          </label>

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
            <button type="submit" style={CONTROL} disabled={pending}>
              {note ? "Save the correction" : "Save the note"}
            </button>
            {result ? (
              <span
                role="status"
                style={{
                  fontSize: "var(--ac-text-xs)",
                  color: result.ok ? "var(--ac-ok)" : "var(--ac-danger)",
                }}
              >
                {result.ok ? result.message : result.error}
              </span>
            ) : null}
          </div>
        </form>
      ) : null}
    </div>
  );
}
