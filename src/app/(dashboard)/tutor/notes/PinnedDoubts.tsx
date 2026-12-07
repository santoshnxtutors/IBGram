"use client";

import { useState } from "react";

/**
 * The doubts a student pinned in class, offered to the tutor as homework.
 *
 * §5.7.7: *"A doubt pinned in class lands in the student's homework list with
 * the board snapshot attached. The loop from confusion to practice closes
 * inside the product instead of in a WhatsApp message."*
 *
 * **Offered, not written.** The tutor presses the button and the text appears
 * in the homework box, where they can edit it before saving — the same shape
 * as attendance: a proposal with evidence, never a verdict. Writing straight
 * into the column would mean the field changes under a tutor who is mid
 * sentence, and would put a student's half-formed question in front of a
 * parent without anybody reading it first.
 *
 * The insertion is done on the existing `<textarea>` rather than through React
 * state, because the note form is uncontrolled (`defaultValue`) and lifting it
 * into state to add one button would re-render the whole desk on every
 * keystroke.
 */

export type DoubtView = {
  id: string;
  text: string;
  /** Pre-formatted on the server; a client locale would break hydration. */
  at: string;
  /** The board as it was when this was pinned, if one was saved. */
  boardSnapshotId?: string | null;
  /**
   * The class it was pinned in, which the board reader checks the tutor
   * against. Added by the notes page, not by `t3-data.ts`.
   */
  sessionId?: string;
};

export function PinnedDoubts({
  doubts,
  homeworkFieldId,
  buildHomework,
}: {
  doubts: DoubtView[];
  homeworkFieldId: string;
  /** The exact text to insert, decided by `homeworkFrom` on the server. */
  buildHomework: string;
}) {
  const [added, setAdded] = useState(false);

  if (doubts.length === 0) return null;

  const add = () => {
    const field = document.getElementById(homeworkFieldId);
    if (!(field instanceof HTMLTextAreaElement)) return;

    const current = field.value.trim();
    // Whole-line containment, matching `mergeHomework` on the server: a tutor
    // who presses this twice must not send the family the same question twice.
    const have = new Set(current.split("\n").map((line) => line.trim()));
    const missing = buildHomework
      .split("\n")
      .filter((line) => line.startsWith("•"))
      .filter((line) => !have.has(line.trim()));

    if (missing.length === 0) {
      setAdded(true);
      return;
    }

    field.value = current ? `${current}\n${missing.join("\n")}` : buildHomework;
    // Uncontrolled field: React is not watching it, so anything listening for
    // a change (validation, a dirty-form guard) has to be told explicitly.
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.focus();
    setAdded(true);
  };

  return (
    <div
      className="rounded-[var(--ac-radius-sm)] border p-3"
      style={{ borderColor: "var(--ac-warn)", background: "var(--ac-warn-50)" }}
    >
      <p className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink)" }}>
        {doubts.length === 1
          ? "Your student pinned a doubt in class"
          : `Your student pinned ${doubts.length} doubts in class`}
      </p>

      <ul className="mt-2 flex flex-col gap-1.5">
        {doubts.map((doubt) => (
          <li key={doubt.id} className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
            <span style={{ color: "var(--ac-ink)" }}>“{doubt.text}”</span>
            <span className="ml-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              {doubt.at}
            </span>
            {doubt.boardSnapshotId && doubt.sessionId && (
              /**
               * The board at the moment the student got lost, on the class
               * record rather than in place. This list sits inside the note
               * form, and the board's own menu renders buttons with no `type`
               * — inside a form each one is a submit button. A new tab, too,
               * because the form is uncontrolled and leaving it loses the note.
               */
              <a
                href={`/tutor/notes/${doubt.sessionId}/#doubt-${doubt.id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="ml-2 text-[length:var(--ac-text-xs)] font-semibold underline underline-offset-2"
                style={{ color: "var(--ac-navy-500)" }}
              >
                See the board when this was pinned<span className="sr-only"> (opens in a new tab)</span>
              </a>
            )}
          </li>
        ))}
      </ul>

      <button
        type="button"
        onClick={add}
        className="mt-3 rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold"
        style={{
          borderColor: "var(--ac-line-strong)",
          background: "var(--ac-surface)",
          color: "var(--ac-ink)",
          minHeight: 44,
        }}
      >
        {added ? "Added — edit it before saving" : "Add to homework"}
      </button>

      <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
        In the student&rsquo;s own words, so they recognise it. Edit freely — nothing is sent until
        you save the note.
      </p>
    </div>
  );
}
