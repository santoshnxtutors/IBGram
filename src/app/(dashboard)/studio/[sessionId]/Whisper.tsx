"use client";

import { useCallback, useEffect, useState } from "react";

import { MAX_WHISPER_LENGTH, type WhisperLine, type WhisperOutcome, mayWhisper } from "@/lib/studio/whisper";

import { readWhispersAction, sendWhisperAction } from "./ops-actions";

/**
 * Ask the team for help without leaving the class.
 *
 * §T6: *"a private, logged channel to ops without leaving the class."* The
 * tutor whose student has the wrong paper, or whose parent has just said
 * something that needs a human, should not be opening WhatsApp while the
 * lesson waits.
 *
 * ## There is no `publishData` in this file, and there must never be
 *
 * Every browser in a LiveKit room receives every data packet. A whisper sent
 * on the room's channel would arrive on the student's machine and be hidden by
 * a React condition, which is not privacy — it is bytes they already have.
 * So this panel talks only to `ops-actions.ts`, which writes a row.
 * `whisper.test.ts` reads this file's source and fails if `publishData` or a
 * `livekit` import ever appears in it.
 *
 * Rendered for the tutor and for staff. A student or parent gets nothing — not
 * a disabled panel, not a collapsed one: nothing, because the feature is
 * "without the family seeing it" and a visible closed door still says there is
 * a room behind it.
 */

type Props = {
  roomId: string;
  /** The role from the join grant, which came from a `StudioParticipant` row. */
  role: string;
};

const OUTCOME_NOTE: Record<WhisperOutcome, string> = {
  "in-room":
    "Sent. Somebody from the team is in this class and can read it now. Nobody else in this class can see it.",
  queued:
    "Sent. Nobody from the team is in this class right now, so it is a help request in the operations queue. Nobody else in this class can see it.",
  sent: "Sent. Nobody else in this class can see it.",
  "not-sent": "Not sent. Your seat in this class could not send it — reload the page and try again.",
};

export function Whisper({ roomId, role }: Props) {
  const allowed = mayWhisper(role);

  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<WhisperLine[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  /** Reads, and RETURNS. Null when this role may not read whispers at all. */
  const read = useCallback(
    async (): Promise<WhisperLine[] | null> => (allowed ? readWhispersAction({ roomId }) : null),
    [allowed, roomId],
  );

  const refresh = useCallback(async () => {
    const lines = await read();
    if (lines) setLines(lines);
  }, [read]);

  /**
   * Loaded when the panel is opened, and after a send — not polled.
   *
   * A poll would mean a POST every few seconds for the whole lesson, and a
   * staff read writes an `AccessLog` row, so polling would bury the rows that
   * record somebody actually looking under thousands that record a panel being
   * open. "Check for a reply" is one click when a reply is expected.
   */
  useEffect(() => {
    if (!open) return;
    let live = true;
    void read().then((lines) => {
      // Closed again before the read returned: a whisper thread is private and
      // there is no reason to hold it in the state of a panel nobody is on.
      if (live && lines) setLines(lines);
    });
    return () => {
      live = false;
    };
  }, [open, read]);

  const send = useCallback(async () => {
    const body = draft.trim();
    if (!body || busy) return;
    setBusy(true);
    setNote("");
    try {
      const outcome = await sendWhisperAction({ roomId, text: body });
      if (outcome !== "not-sent") setDraft("");
      await refresh();
      // Says what actually happened to it. "Sent to the team" used to be said
      // whether or not anybody from the team would ever see it.
      setNote(OUTCOME_NOTE[outcome]);
    } catch {
      setNote("That may not have gone through. Press Check for a reply to see whether it is there, or send it again.");
    } finally {
      setBusy(false);
    }
  }, [draft, busy, roomId, refresh]);

  if (!allowed) return null;

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold"
        style={{
          borderColor: "var(--ac-line-strong)",
          background: "var(--ac-surface)",
          color: "var(--ac-ink)",
          minHeight: 44,
        }}
      >
        {/* Colour never carries the meaning on its own — the word "private" does. */}
        Ask the team — private
      </button>
    );
  }

  return (
    <section
      className="flex w-full flex-col rounded-[var(--ac-radius)] border"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
      aria-label="Private channel to the team"
    >
      <div
        className="flex items-center justify-between border-b px-3 py-2"
        style={{ borderColor: "var(--ac-line)", background: "var(--ac-navy-50)" }}
      >
        <p className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink)" }}>
          Ask the team — private
        </p>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Close the private channel"
          className="rounded-[var(--ac-radius-sm)] px-2 text-[length:var(--ac-text-sm)]"
          style={{ color: "var(--ac-ink-2)", minHeight: 44 }}
        >
          Hide
        </button>
      </div>

      <p
        className="border-b px-3 py-2 text-[length:var(--ac-text-xs)]"
        style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink-3)" }}
      >
        The student and the parent cannot see this. It is kept with the lesson record and
        cannot be deleted.
      </p>

      <div className="max-h-56 min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {lines.length === 0 ? (
          <p className="py-4 text-center text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            Nothing yet. Type what you need and the team will pick it up.
          </p>
        ) : (
          lines.map((line) => (
            <div key={line.id} className="mb-2">
              <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                {line.from === "staff" ? "The team" : line.from === "tutor" ? "You asked" : "Message"}
                {" · "}
                <span className="ac-num">
                  {new Date(line.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
              </p>
              <p
                className="whitespace-pre-wrap break-words text-[length:var(--ac-text-sm)]"
                style={{ color: "var(--ac-ink)" }}
              >
                {line.body}
              </p>
            </div>
          ))
        )}
      </div>

      <div className="border-t p-2" style={{ borderColor: "var(--ac-line)" }}>
        <label htmlFor="whisper-draft" className="sr-only">
          What do you need from the team?
        </label>
        <textarea
          id="whisper-draft"
          value={draft}
          rows={2}
          onChange={(event) => setDraft(event.target.value.slice(0, MAX_WHISPER_LENGTH))}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
          placeholder="What do you need?"
          className="w-full rounded-[var(--ac-radius-sm)] border px-2 py-2 text-[length:var(--ac-text-sm)]"
          style={{
            borderColor: "var(--ac-line-strong)",
            background: "var(--ac-surface)",
            color: "var(--ac-ink)",
          }}
        />
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            onClick={() => void send()}
            disabled={!draft.trim() || busy}
            className="flex-1 rounded-[var(--ac-radius-sm)] px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold disabled:opacity-40"
            style={{ background: "var(--ac-navy-500)", color: "#fff", minHeight: 44 }}
          >
            {busy ? "Sending…" : "Send"}
          </button>
          <button
            type="button"
            onClick={() => void refresh()}
            className="rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold"
            style={{
              borderColor: "var(--ac-line-strong)",
              background: "var(--ac-surface)",
              color: "var(--ac-ink)",
              minHeight: 44,
            }}
          >
            Check for a reply
          </button>
        </div>
        {note && (
          <p
            role="status"
            className="mt-1 text-[length:var(--ac-text-xs)]"
            style={{ color: "var(--ac-ink-2)" }}
          >
            {note}
          </p>
        )}
      </div>
    </section>
  );
}
