"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { loadRoomNoteAction, saveNoteDraftAction, saveRoomNoteAction } from "./note-actions";

/**
 * The lesson note, written during the lesson.
 *
 * teacherplan §T6: *"A note written in the last two minutes of class is worth
 * ten written from memory that evening."* So the Phase 8 `LessonNote` lives in
 * the room — topics, homework with a due date, and the private note the
 * student never sees.
 *
 * ## Nothing here touches the data channel
 *
 * Every other surface in this room publishes to a LiveKit topic, and this one
 * deliberately does not. There is nobody to broadcast a lesson note to: the
 * student must not see the private half, and the shared half is theirs to read
 * afterwards from the note itself. A packet is a packet — every browser in the
 * room receives it — so the lazy and the safe answer are the same one, and the
 * absence of `publishData` in this file is a property worth keeping.
 *
 * ## The draft, and what is not in it
 *
 * Topics, homework and the due date autosave to `StudioEvent` `note.draft`
 * every few seconds, so a dropped connection or a reloaded tab does not lose
 * twenty minutes of typing. The **private note is not in that draft** —
 * `saveNoteDraftAction` has no parameter for it. `StudioEvent` is the
 * append-only evidence stream, read by the admin wall and unable to be
 * deleted; a candid assessment of a child does not belong there. It is kept in
 * this tab's own `sessionStorage` until the note is saved, which survives a
 * reload and never leaves the device.
 */

type Props = {
  roomId: string;
  sessionId: string;
  role: string;
};

/** Long enough that it is not typing on every keystroke, short enough to save a tab crash. */
const AUTOSAVE_MS = 3_000;

const label = { color: "var(--ac-ink-2)" } as const;
const field = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
} as const;

export function InRoomNote({ roomId, sessionId, role }: Props) {
  const [topics, setTopics] = useState("");
  const [homework, setHomework] = useState("");
  const [due, setDue] = useState("");
  const [rating, setRating] = useState("");
  const [privateNote, setPrivateNote] = useState("");
  const [share, setShare] = useState(false);

  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  /** Set while the load is populating state, so the autosave does not fire on it. */
  const hydrating = useRef(true);
  const privateKey = `ibgram.studio.private.${sessionId}`;

  /* ------------------------------------------------------------------- load */

  useEffect(() => {
    let live = true;
    void loadRoomNoteAction({ roomId }).then((result) => {
      if (!live) return;
      if (result.ok) {
        setTopics(result.topicsCovered);
        setHomework(result.homework);
        setDue(result.homeworkDue);
        setRating(result.studentRating);
        setPrivateNote(result.privateNote);
        setShare(result.sharedWithParent);
        if (result.fromDraft) setStatus("Picked up where you left off.");
      }

      /**
       * The private half, restored from THIS TAB only, and restored here.
       *
       * It used to be its own mount effect, which read storage and wrote state
       * synchronously — a cascading render, and one that raced the load above:
       * whichever landed second won, so a saved draft could overwrite the
       * server's note or the other way round depending on network timing.
       *
       * Folded into the load's callback it is ordered, guarded by the same
       * `live` check, and runs after the server value is known — so the
       * `current ||` below means "keep the tab's draft only when the server
       * had nothing", which is what was intended all along.
       *
       * Wrapped because storage throws in a private window and returns null
       * with site data cleared — neither may stop a tutor writing a note.
       */
      try {
        const kept = sessionStorage.getItem(privateKey);
        if (kept) setPrivateNote((current) => current || kept);
      } catch {
        /* no storage, no restore — the field is simply empty */
      }

      setLoaded(true);
      // One tick later: the state writes above have flushed by the time the
      // autosave effect next runs, so it sees the loaded values as "unchanged".
      hydrating.current = false;
    });
    return () => {
      live = false;
    };
  }, [roomId, privateKey]);

  /**
   * The private half, restored from this tab only.
   *
   * Wrapped because storage throws in a private window and returns null with
   * site data cleared — neither of which may stop a tutor writing a note.
   */
  useEffect(() => {
    if (!loaded) return;
    try {
      if (privateNote) sessionStorage.setItem(privateKey, privateNote);
      else sessionStorage.removeItem(privateKey);
    } catch {
      /* nothing to do and nothing to tell the tutor about mid-lesson */
    }
  }, [privateNote, privateKey, loaded]);

  /* -------------------------------------------------------------- autosave */

  useEffect(() => {
    if (!loaded || hydrating.current) return;
    if (!topics && !homework && !due) return;

    const timer = setTimeout(() => {
      // Three named arguments. There is no private note here and no
      // parameter to put one in.
      void saveNoteDraftAction({ roomId, topicsCovered: topics, homework, homeworkDue: due });
      setStatus("Draft kept.");
    }, AUTOSAVE_MS);

    return () => clearTimeout(timer);
  }, [roomId, topics, homework, due, loaded]);

  /* ------------------------------------------------------------------- save */

  const save = useCallback(async () => {
    setSaving(true);
    setError("");
    setStatus("");
    const result = await saveRoomNoteAction({
      roomId,
      topicsCovered: topics,
      homework,
      homeworkDue: due,
      studentRating: rating,
      privateNote,
      shareWithParent: share,
    });
    setSaving(false);
    if (result.ok) {
      setStatus(result.message);
      try {
        sessionStorage.removeItem(privateKey);
      } catch {
        /* saved either way */
      }
    } else {
      setError(result.error);
    }
  }, [roomId, topics, homework, due, rating, privateNote, share, privateKey]);

  /**
   * Only the tutor mounts this at all.
   *
   * The server action refuses anybody else as well — two independent checks,
   * because this is the component holding the field a family must never read.
   */
  if (role !== "tutor") return null;

  return (
    <section
      className="flex w-full flex-col gap-3 rounded-[var(--ac-radius)] border p-3"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
      aria-labelledby="in-room-note-heading"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h2
          id="in-room-note-heading"
          className="text-[length:var(--ac-text-base)] font-semibold"
          style={{ color: "var(--ac-ink)" }}
        >
          Write up this class
        </h2>
        <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          Saved as you type
        </p>
      </div>

      <label className="flex flex-col gap-1 text-[length:var(--ac-text-sm)]" style={label}>
        What the lesson covered
        <textarea
          value={topics}
          onChange={(event) => setTopics(event.target.value.slice(0, 4000))}
          rows={4}
          placeholder="Topics, in your own words"
          className="w-full rounded-[var(--ac-radius-sm)] border px-2 py-2 text-[length:var(--ac-text-sm)]"
          style={field}
        />
      </label>

      <label className="flex flex-col gap-1 text-[length:var(--ac-text-sm)]" style={label}>
        Homework
        <textarea
          value={homework}
          onChange={(event) => setHomework(event.target.value.slice(0, 4000))}
          rows={3}
          placeholder="What to do before the next class"
          className="w-full rounded-[var(--ac-radius-sm)] border px-2 py-2 text-[length:var(--ac-text-sm)]"
          style={field}
        />
      </label>

      <label className="flex flex-col gap-1 text-[length:var(--ac-text-sm)]" style={label}>
        Due by
        {/* Native date input: the phone keyboard for a date, for free. */}
        <input
          type="date"
          value={due}
          onChange={(event) => setDue(event.target.value)}
          className="w-full rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
          style={{ ...field, minHeight: 44 }}
        />
      </label>

      <label className="flex flex-col gap-1 text-[length:var(--ac-text-sm)]" style={label}>
        How the class went, out of 5
        <select
          value={rating}
          onChange={(event) => setRating(event.target.value)}
          className="w-full rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
          style={{ ...field, minHeight: 44 }}
        >
          <option value="">Leave blank</option>
          {[1, 2, 3, 4, 5].map((value) => (
            <option key={value} value={String(value)}>
              {value}
            </option>
          ))}
        </select>
      </label>

      <div
        className="rounded-[var(--ac-radius-sm)] border p-2"
        style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface-2)" }}
      >
        <label className="flex flex-col gap-1 text-[length:var(--ac-text-sm)]" style={label}>
          Private note
          <textarea
            value={privateNote}
            onChange={(event) => setPrivateNote(event.target.value.slice(0, 4000))}
            rows={3}
            placeholder="For you and operations only"
            aria-describedby="private-note-help"
            className="w-full rounded-[var(--ac-radius-sm)] border px-2 py-2 text-[length:var(--ac-text-sm)]"
            style={field}
          />
        </label>
        {/* The promise is stated on the screen, not just kept in the schema —
            a tutor who is not sure writes nothing useful here. */}
        <p
          id="private-note-help"
          className="mt-1 text-[length:var(--ac-text-xs)]"
          style={{ color: "var(--ac-ink-2)" }}
        >
          The student and their family never see this. It is not shared, not
          autosaved to the lesson record, and not in the recap.
        </p>
      </div>

      <label className="flex items-center gap-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink)", minHeight: 44 }}>
        <input
          type="checkbox"
          checked={share}
          onChange={(event) => setShare(event.target.checked)}
          style={{ width: 20, height: 20 }}
        />
        Share the topics and homework with the family
      </label>

      <button
        type="button"
        onClick={() => void save()}
        disabled={saving || topics.trim().length < 3}
        className="w-full rounded-[var(--ac-radius-sm)] px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold disabled:opacity-40"
        style={{ background: "var(--ac-navy-500)", color: "#fff", minHeight: 44 }}
      >
        {saving ? "Saving…" : "Save the note"}
      </button>

      {error ? (
        <p role="alert" className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-danger)" }}>
          {error}
        </p>
      ) : null}
      {status ? (
        <p role="status" className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          {status}
        </p>
      ) : null}
    </section>
  );
}
