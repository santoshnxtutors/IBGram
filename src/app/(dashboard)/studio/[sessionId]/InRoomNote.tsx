"use client";

import { type MutableRefObject, useCallback, useEffect, useRef, useState } from "react";

import { reloadIfDeployed } from "@/lib/studio/poll";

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
 * `saveNoteDraftAction` has no parameter for it. `StudioEvent` is the evidence
 * stream, read by the admin wall; a candid assessment of a child does not
 * belong there. It is kept in this tab's own `sessionStorage` until the note
 * is saved, which survives a reload and never leaves the device.
 *
 * "Draft kept" is the server's answer, never an assumption, and it is only ever
 * about the text on the screen. A save that fails is said plainly and tried
 * again until one gets through. Until then this tab keeps the text as well,
 * beside the private note: it is the one copy of the tutor's typing.
 *
 * A draft is not the note, so nothing here calls one saved: that is what the
 * button does. A class that ends without it keeps the draft, and the note desk
 * (`loadNoteDesk`) starts that tutor's form from it. The private note is in no
 * draft, so only the button keeps that.
 *
 * The desk reads the server's draft, so that has to be the last thing typed.
 * It is sent every few seconds of typing, pause or no pause, and at once when
 * the tutor moves on from the form, when the form closes, and when the
 * classroom asks through `flushRef`.
 *
 * ## A note that did not load is not an empty note
 *
 * The form stays shut until the saved note has arrived. Opened blank after a
 * failed load, its next save would replace the note already kept.
 */

type Props = {
  roomId: string;
  sessionId: string;
  role: string;
  /** Filled with "send the draft now", for the classroom to await before it ends the class or leaves. */
  flushRef?: MutableRefObject<(() => Promise<void>) | null>;
};

/** Long enough that it is not typing on every keystroke, short enough to save a tab crash. */
const AUTOSAVE_MS = 3_000;

/** The three autosaved fields as one value, to tell which text an answer was about. */
const sharedText = (topics: string, homework: string, due: string) => JSON.stringify([topics, homework, due]);

const label = { color: "var(--ac-ink-2)" } as const;
const field = {
  borderColor: "var(--ac-line-strong)",
  background: "var(--ac-surface)",
  color: "var(--ac-ink)",
} as const;

export function InRoomNote({ roomId, sessionId, role, flushRef }: Props) {
  const [topics, setTopics] = useState("");
  const [homework, setHomework] = useState("");
  const [due, setDue] = useState("");
  const [rating, setRating] = useState("");
  const [privateNote, setPrivateNote] = useState("");
  /** The private note the server has: as it loaded, or as last saved from here. */
  const [savedPrivate, setSavedPrivate] = useState("");
  const [share, setShare] = useState(false);

  const [loaded, setLoaded] = useState(false);
  /** The saved note did not arrive. `attempt` counts the tries, to ask again. */
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  /** The last answer about the note: which text, whether the server has it, and what to say. */
  const [answer, setAnswer] = useState({ text: sharedText("", "", ""), kept: true, says: "" });
  /** The text of a draft on its way. Until that is answered, the server may hold it instead. */
  const [sending, setSending] = useState<string | null>(null);

  const text = sharedText(topics, homework, due);
  const blank = !topics.trim() && !homework.trim() && !due;
  /** Nothing to lose: the server has this very text and no other is on its way, or there is none. */
  const safe = blank || (answer.kept && answer.text === text && (sending ?? text) === text);
  /** The last save failed, or the note has not opened yet: nothing is autosaved until it does. */
  const atRisk = !safe && (!loaded || !answer.kept);
  // A failure stays up while the tutor types on. Anything else that was said
  // goes as soon as it may no longer be true of the text on the screen.
  const says = atRisk || (safe && answer.text === text) ? answer.says : "";

  const privateKey = `ibgram.studio.private.${sessionId}`;
  const unsentKey = `ibgram.studio.unsent.${sessionId}`;

  /* ------------------------------------------------------------------- load */

  useEffect(() => {
    let live = true;
    const refused = (failure?: unknown) => {
      reloadIfDeployed(failure);
      if (live) setFailed(true);
    };
    void loadRoomNoteAction({ roomId }).then((result) => {
      if (!live) return;
      // Not a blank note: see the header. Nothing below may run on a refusal.
      if (!result.ok) return refused();
      setTopics(result.topicsCovered);
      setHomework(result.homework);
      setDue(result.homeworkDue);
      setRating(result.studentRating);
      setPrivateNote(result.privateNote);
      setSavedPrivate(result.privateNote);
      setShare(result.sharedWithParent);
      setAnswer({
        text: sharedText(result.topicsCovered, result.homework, result.homeworkDue),
        kept: true,
        says: result.fromDraft ? "Picked up where you left off." : "",
      });

      /**
       * The private half, restored from THIS TAB only, and restored here.
       *
       * It used to be its own mount effect, which read storage and wrote state
       * synchronously — a cascading render, and one that raced the load above:
       * whichever landed second won, so a saved draft could overwrite the
       * server's note or the other way round depending on network timing.
       *
       * Folded into the load's callback it is ordered, guarded by the same
       * `live` check, and runs after the server value is known. This tab's
       * copy is only there while it differs from the saved one (see below),
       * so it is newer typing — an emptied box too — and goes in over it.
       *
       * Wrapped because storage throws in a private window and returns null
       * with site data cleared — neither may stop a tutor writing a note.
       */
      try {
        const kept = sessionStorage.getItem(privateKey);
        if (kept !== null) setPrivateNote(kept);
        // The shared half is only here when the server never said it had it,
        // so it goes in over what the server sent, and is saved from there.
        const unsent = sessionStorage.getItem(unsentKey);
        if (unsent) {
          const [covered, work, by] = JSON.parse(unsent) as [string, string, string];
          setTopics(covered);
          setHomework(work);
          setDue(by);
        }
      } catch {
        /* no storage, no restore — the form is simply what the server sent */
      }

      setLoaded(true);
    }, refused);
    return () => {
      live = false;
    };
  }, [roomId, privateKey, unsentKey, attempt]);

  /**
   * What only this tab has: each half until the server has it. Closing the
   * form or reloading the page would lose it. A copy the server has caught up
   * with is let go, so one found on opening is never older than the note.
   *
   * Wrapped because storage throws in a private window and returns null with
   * site data cleared — neither of which may stop a tutor writing a note.
   */
  useEffect(() => {
    if (!loaded) return;
    try {
      if (privateNote === savedPrivate) sessionStorage.removeItem(privateKey);
      else sessionStorage.setItem(privateKey, privateNote);
      if (safe) sessionStorage.removeItem(unsentKey);
      else sessionStorage.setItem(unsentKey, text);
    } catch {
      /* nothing to do and nothing to tell the tutor about mid-lesson */
    }
  }, [privateNote, savedPrivate, privateKey, safe, text, unsentKey, loaded]);

  /* -------------------------------------------------------------- autosave */

  /** The form as it stands, for a send that runs later: the timer, a blur, the way out. */
  const form = useRef({ topics, homework, due, text, sending, unsent: false });
  useEffect(() => {
    form.current = { topics, homework, due, text, sending, unsent: loaded && !safe };
  });

  /** Send the draft now, unless the server has this text or is being sent it. */
  const send = useCallback(async () => {
    const now = form.current;
    if (!now.unsent || now.sending === now.text) return;
    // Said here and not at the next render: a blur and the form closing come together.
    now.sending = now.text;
    setSending(now.text);
    // Three named arguments. There is no private note here and no
    // parameter to put one in.
    const kept = await saveNoteDraftAction({
      roomId,
      topicsCovered: now.topics,
      homework: now.homework,
      homeworkDue: now.due,
    }).then(
      (result) => result.ok,
      (failure: unknown) => {
        reloadIfDeployed(failure);
        return false;
      },
    );
    // Unless a later text went after this one: that is still on its way.
    setSending((last) => (last === now.text ? null : last));
    // Taken in whatever is on the screen by now: it is what the server has.
    // Only the note's own save, of this same text, may have got there first.
    setAnswer((last) =>
      last.kept && last.text === now.text
        ? last
        : { text: now.text, kept, says: kept ? "Draft kept." : "Not saved yet. Keep this open and it will try again." },
    );
    // This tab's copy is let go here as well: the form may have closed by now,
    // and the effect above with it. Not if a later text went after this one,
    // which the server will hold instead.
    if (!kept || form.current.sending !== now.text) return;
    try {
      if (sessionStorage.getItem(unsentKey) === now.text) sessionStorage.removeItem(unsentKey);
    } catch {
      /* the next opening sends it again, which costs nothing */
    }
  }, [roomId, unsentKey]);

  useEffect(() => {
    // One at a time: what is typed meanwhile goes after the answer. Typing does
    // not restart the wait, or steady typing would never be sent at all.
    // A failed answer is a new one, so this effect runs again: the next try.
    if (!loaded || safe || sending !== null) return;
    const timer = setTimeout(() => void send(), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [loaded, safe, sending, answer, send]);

  // What is still unsent goes with the form: another panel, or the class ending.
  useEffect(() => {
    if (flushRef) flushRef.current = send;
    return () => {
      if (flushRef) flushRef.current = null;
      void send();
    };
  }, [flushRef, send]);

  /* ------------------------------------------------------------------- save */

  const save = useCallback(async () => {
    setSaving(true);
    setError("");
    setAnswer((last) => ({ ...last, says: "" }));
    const result = await saveRoomNoteAction({
      roomId,
      topicsCovered: topics,
      homework,
      homeworkDue: due,
      studentRating: rating,
      privateNote,
      shareWithParent: share,
    }).catch((failure: unknown) => {
      reloadIfDeployed(failure);
      // Written, and the family told, before the answer is sent: it may have landed.
      return {
        ok: false as const,
        error: "The note may not have been saved. Check your connection and press Save the note again.",
      };
    });
    setSaving(false);
    if (result.ok) {
      setAnswer({ text, kept: true, says: result.message });
      // The server has the private half now, so this tab lets its copy go.
      setSavedPrivate(privateNote);
    } else {
      setError(result.error);
    }
  }, [roomId, topics, homework, due, text, rating, privateNote, share]);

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
      // Focus leaving the form is the tutor moving on, often to End class: that
      // action queues behind this one, so the draft is with the server first.
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) void send();
      }}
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
          {!loaded ? (failed ? "Not opened" : "Opening…") : atRisk ? "Not saved yet" : "Draft kept as you type"}
        </p>
      </div>

      {failed ? (
        <>
          <p role="alert" className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-danger)" }}>
            The note for this class did not load, so it cannot be written in yet. Nothing you saved before has
            changed.
          </p>
          <button
            type="button"
            onClick={() => {
              setFailed(false);
              setAttempt((count) => count + 1);
            }}
            className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold"
            style={{ ...field, minHeight: 44 }}
          >
            Try again
          </button>
        </>
      ) : null}

      <label className="flex flex-col gap-1 text-[length:var(--ac-text-sm)]" style={label}>
        What the lesson covered
        <textarea
          value={topics}
          disabled={!loaded}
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
          disabled={!loaded}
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
          disabled={!loaded}
          onChange={(event) => setDue(event.target.value)}
          className="w-full rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
          style={{ ...field, minHeight: 44 }}
        />
      </label>

      <label className="flex flex-col gap-1 text-[length:var(--ac-text-sm)]" style={label}>
        How the class went, out of 5
        <select
          value={rating}
          disabled={!loaded}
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
            disabled={!loaded}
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
          disabled={!loaded}
          onChange={(event) => setShare(event.target.checked)}
          style={{ width: 20, height: 20 }}
        />
        Share the topics and homework with the family
      </label>

      <p id="save-note-help" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
        This stays a draft until you save the note. If you end the class first, the draft of the topics and
        homework waits for you under Lesson notes, not yet sent. The private note is only kept by saving here.
      </p>
      <button
        type="button"
        onClick={() => void save()}
        aria-describedby="save-note-help"
        disabled={!loaded || saving || topics.trim().length < 3}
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
      {says ? (
        <p role="status" className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          {says}
        </p>
      ) : null}
    </section>
  );
}
