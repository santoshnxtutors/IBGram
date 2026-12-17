"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ConnectionState, type Room, RoomEvent } from "livekit-client";

import {
  CRITERION_LABELS,
  CRITERION_SETS,
  CRITERION_STATES,
  type Checklist,
  type CriterionState,
  MAX_PARAGRAPH_LENGTH,
  type Paragraph,
  changedSince,
  criterionSet,
  forCriterion,
  isCriterionState,
  mergeParagraphs,
  nextCriterion,
  paragraphsFromText,
  parseParagraph,
  progress,
  restoreOnto,
  totalMarks,
  versionsOf,
  visible,
  wordCount,
  wordCountNote,
} from "@/lib/studio/iaee";
import { MAX_MESSAGE_BYTES } from "@/lib/studio/board";
import { fromStudent } from "@/lib/studio/channel";
import { fromTutor } from "@/lib/studio/moderation";
import { reloadIfDeployed } from "@/lib/studio/poll";

import {
  listIaEeRevisionsAction,
  loadIaEeAction,
  restoreIaEeRevisionAction,
  saveIaEeAction,
} from "./iaee-actions";
import { say, useRetell } from "./useRetell";

/**
 * The IA / EE workspace — teacherplan.md §7 Phase T6.
 *
 * > *"Long-form, collaborative, with the criterion checklist down the side.
 * > Internal Assessment is where IB families spend real money and where nobody
 * > has built anything good."*
 *
 * The rules live in `@/lib/studio/iaee`; this file is the wiring, the same
 * division `Board.tsx` keeps with `board.ts`.
 *
 * ## Why the checklist is beside the text and not a separate tab
 *
 * The criteria are the point. An IA is not marked on whether it reads well,
 * it is marked on five named things, and a student writing with the list out
 * of sight writes an essay and then tries to retrofit it. Keeping both on
 * screen is the whole reason this is not simply a shared text box — and it is
 * why the checklist is a column at desktop width and a strip above the text on
 * a phone, rather than being hidden behind a toggle.
 *
 * ## Saving
 *
 * Every edit broadcasts a diff immediately — that is what makes it
 * collaborative. The DATABASE write is throttled to once every
 * `SAVE_EVERY_MS`, because each one sends and rewrites the whole document.
 *
 * Only a LOCAL edit makes the draft dirty, and only a dirty draft is saved:
 * the person who typed saves, not every browser that merely received it. The
 * last edits before a pause go out when the throttle allows, and anything still
 * pending goes when the tab is hidden or the panel closes. The save used to sit
 * in an effect's cleanup with the draft in its dependencies, and React runs a
 * cleanup on every dependency change — so every keystroke, local or remote,
 * wrote the whole document from both sides and the throttle never applied.
 *
 * A save the server refused or never got leaves the draft dirty: it is said on
 * the page and sent again when the throttle next allows, edit or no edit.
 *
 * ## On the wire
 *
 * Each changed paragraph goes in a frame of its own. They used to share one,
 * which was dropped whole when it passed the packet limit, and the paragraph
 * that pushed it over was in every frame after: one long paragraph in a
 * script of three bytes a character stopped every edit for the rest of the
 * lesson. A frame past the limit now goes as a text stream, as the board's
 * strokes do.
 *
 * ## Catching up
 *
 * A screen that opens the draft asks the room for it, and asks again when its
 * own line comes back; whoever is writing answers it a paragraph a frame. The
 * frames told on somebody's arrival are not enough: the panel opens on the
 * tutor's stage frame, which comes in the same burst, so they go by before it
 * is listening — and that screen's next save wrote the older saved paragraphs
 * over the tutor's newer ones.
 */

const TOPIC = "iaee";
const SAVE_EVERY_MS = 20_000;
/** "Tell me the draft": a screen that has just opened it, or whose line is back. */
const ASK = JSON.stringify({ ask: true });
/** One answer to each person this often, however often they ask. */
const ANSWER_EVERY_MS = 2_000;
/** The most a streamed frame may run to: one paragraph at its longest with every character escaped, and room to spare. */
const MAX_STREAM = 64_000;

/** LiveKit's own record of who sent something. */
type Sender = { identity?: string; attributes?: Readonly<Record<string, string>> };

/** Only the two people writing it change it, by the role signed into the sender's token. */
const writes = (sender?: Sender) => fromTutor(sender) || fromStudent(sender);

/** One frame to the room, or to one person in it. */
function tell(room: Room, frame: object, to?: string): void {
  const body = JSON.stringify(frame);
  if (new TextEncoder().encode(body).byteLength <= MAX_MESSAGE_BYTES) return say(room, TOPIC, body, to);
  // As `say`: LiveKit logs a send it refuses, whatever catches it.
  if (room.state !== ConnectionState.Connected && room.state !== ConnectionState.SignalReconnecting) return;
  void room.localParticipant
    .sendText(body, { topic: TOPIC, ...(to ? { destinationIdentities: [to] } : {}) })
    .catch(() => undefined);
}

type Props = {
  room: Room;
  roomId: string;
  /** An observer may read the draft but never change it. */
  canEdit: boolean;
  /** The tutor may put an earlier draft back. The server re-checks. */
  canRestore?: boolean;
};

type Revision = Awaited<ReturnType<typeof listIaEeRevisionsAction>>[number];

const nonce = () => Math.floor(Math.random() * 2 ** 31);

/** A new paragraph's identity. Random nonce: see `winner` in board.ts. */
function freshParagraph(criterion: string | null): Paragraph {
  return {
    id: crypto.randomUUID(),
    version: 1,
    versionNonce: Math.floor(Math.random() * 2 ** 31),
    text: "",
    criterion,
  };
}

export function IaEeDocument({ room, roomId, canEdit, canRestore = false }: Props) {
  const [setId, setSetId] = useState<string>("ee");
  const [title, setTitle] = useState("");
  const [paragraphs, setParagraphs] = useState<Paragraph[]>([]);
  const [checklist, setChecklist] = useState<Checklist>({});
  const [loaded, setLoaded] = useState(false);
  /** The first read failed: said, with a way to try again, rather than "Opening" for ever. */
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [focus, setFocus] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [revisions, setRevisions] = useState<Revision[] | null>(null);
  const [historyNote, setHistoryNote] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  /** Saves that have failed in a row. Above zero, the newest edits are not in the database. */
  const [failures, setFailures] = useState(0);

  const sent = useRef<Map<string, number>>(new Map());
  const applying = useRef(false);
  const lastSave = useRef(0);

  /** The draft as it stands, local and remote edits both, for whichever save runs next. */
  const draft = useRef({ setId, title, paragraphs, checklist });
  /** A local edit has not been saved yet. */
  const dirty = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    draft.current = { setId, title, paragraphs, checklist };
  }, [setId, title, paragraphs, checklist]);

  const set = criterionSet(setId) ?? CRITERION_SETS[0]!;

  /* ------------------------------------------------------------ first load */

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let stored: Awaited<ReturnType<typeof loadIaEeAction>>;
      try {
        stored = await loadIaEeAction({ roomId });
      } catch (failure) {
        reloadIfDeployed(failure);
        if (!cancelled) setLoadFailed(true);
        return;
      }
      if (cancelled) return;
      if (stored) {
        setSetId(stored.setId);
        setTitle(stored.title);
        // Merged, not replaced: a paragraph told to this screen while it was
        // still opening can be newer than the saved copy.
        setParagraphs((arrived) => mergeParagraphs(stored.paragraphs, arrived));
        const states: Checklist = {};
        for (const [key, value] of Object.entries(stored.checklist)) {
          if (isCriterionState(value)) states[key] = value;
        }
        setChecklist(states);
        sent.current = versionsOf(stored.paragraphs);
      }
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [roomId, attempt]);

  /**
   * The draft again, a paragraph a frame: to whoever asks or arrives, and to
   * the room when this screen's own line comes up, with what was typed while
   * it was down — asking, then, for what the others typed meanwhile. The
   * higher version wins every merge, so telling it twice changes nothing. The
   * title, the set and the checklist carry no version, so they are not told
   * again: an older copy would replace a newer one.
   */
  const retell = (to?: string) => {
    if (!canEdit || !loaded) return;
    for (const paragraph of paragraphs) tell(room, { paragraphs: [paragraph] }, to);
  };
  const answer = useRef(retell);
  useEffect(() => {
    answer.current = retell;
  });
  useRetell(room, (to) => {
    if (!to && canEdit) say(room, TOPIC, ASK);
    retell(to?.identity);
  });

  /* ---------------------------------------------------------------- receive */

  useEffect(() => {
    const take = (text: string) => {
      let frame: { paragraphs?: unknown; checklist?: unknown; title?: unknown; setId?: unknown } | null;
      try {
        frame = JSON.parse(text);
      } catch {
        // One malformed packet must not take the document down for the lesson.
        return;
      }
      if (!frame || typeof frame !== "object") return;

      applying.current = true;

      if (Array.isArray(frame.paragraphs)) {
        const incoming: Paragraph[] = [];
        for (const raw of frame.paragraphs) {
          const paragraph = parseParagraph(raw);
          if (paragraph) incoming.push(paragraph);
        }
        if (incoming.length > 0) {
          setParagraphs((local) => {
            const merged = mergeParagraphs(local, incoming);
            // Remote versions count as sent: echoing them back would loop.
            for (const paragraph of incoming) sent.current.set(paragraph.id, paragraph.version);
            return merged;
          });
        }
      }

      if (frame.checklist && typeof frame.checklist === "object") {
        const states: Checklist = {};
        for (const [key, value] of Object.entries(frame.checklist as Record<string, unknown>)) {
          if (isCriterionState(value)) states[key] = value;
        }
        setChecklist(states);
      }

      if (typeof frame.title === "string") setTitle(frame.title.slice(0, 200));
      if (typeof frame.setId === "string" && criterionSet(frame.setId)) setSetId(frame.setId);

      applying.current = false;
    };

    /** When each person was last answered. */
    const answered = new Map<string, number>();
    const onData = (payload: Uint8Array, participant?: Sender, _k?: unknown, topic?: string) => {
      if (topic !== TOPIC || !writes(participant)) return;
      const text = new TextDecoder().decode(payload);
      if (text !== ASK) {
        take(text);
        return;
      }
      const identity = participant?.identity;
      const now = Date.now();
      if (!identity || now - (answered.get(identity) ?? -Infinity) < ANSWER_EVERY_MS) return;
      answered.set(identity, now);
      answer.current(identity);
    };

    /** A frame too big for one packet. */
    const onStream = async (reader: AsyncIterable<string>, { identity }: { identity: string }) => {
      if (!writes(room.remoteParticipants.get(identity))) return;
      let text = "";
      try {
        for await (const part of reader) {
          text += part;
          if (text.length > MAX_STREAM) return;
        }
      } catch {
        // Cut off by a dropped line, as a packet can be: the next edit to the
        // paragraph, or the sender's re-tell once their line is back, brings it.
        return;
      }
      take(text);
    };

    room.on(RoomEvent.DataReceived, onData);
    room.registerTextStreamHandler(TOPIC, (reader, from) => void onStream(reader, from));
    // Listening now, so the answers land: see "Catching up".
    if (canEdit) say(room, TOPIC, ASK);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
      room.unregisterTextStreamHandler(TOPIC);
    };
  }, [room, canEdit]);

  /* ------------------------------------------------------------------- send */

  const broadcast = useCallback(
    (next: { paragraphs?: Paragraph[]; checklist?: Checklist; title?: string; setId?: string }) => {
      if (!canEdit || applying.current) return;

      if (next.paragraphs) {
        for (const paragraph of changedSince(next.paragraphs, sent.current)) tell(room, { paragraphs: [paragraph] });
        sent.current = versionsOf(next.paragraphs);
      }

      const frame: Record<string, unknown> = {};
      if (next.checklist) frame.checklist = next.checklist;
      if (next.title !== undefined) frame.title = next.title;
      if (next.setId !== undefined) frame.setId = next.setId;
      if (Object.keys(frame).length > 0) tell(room, frame);
    },
    [room, canEdit],
  );

  /** Save the draft now, if a local edit is waiting. */
  const flush = useCallback(() => {
    clearTimeout(saveTimer.current);
    saveTimer.current = undefined;
    if (!canEdit || !dirty.current) return;
    dirty.current = false;
    lastSave.current = Date.now();
    void saveIaEeAction({ roomId, ...draft.current })
      .then(
        (result) => result.ok,
        (failure: unknown) => {
          reloadIfDeployed(failure);
          return false;
        },
      )
      .then((kept) => {
        // Not kept, so still to be saved, whichever of the ways out comes first.
        if (!kept) dirty.current = true;
        setFailures((count) => (kept ? 0 : count + 1));
      });
  }, [canEdit, roomId]);

  /**
   * A local edit happened: save it — at once if the throttle allows, otherwise
   * when it does. `body` is the draft including this edit, which the state
   * above will not show until the next render.
   */
  const persist = useCallback(
    (now: number, body: { setId: string; title: string; paragraphs: Paragraph[]; checklist: Checklist }, force = false) => {
      if (!canEdit) return;
      draft.current = body;
      dirty.current = true;
      const wait = force ? 0 : SAVE_EVERY_MS - (now - lastSave.current);
      if (wait <= 0) flush();
      else saveTimer.current ??= setTimeout(flush, wait);
    },
    [canEdit, flush],
  );

  // A failed save is sent again as an edit would be, so the last thing typed
  // before a pause is not left waiting for the next keystroke.
  useEffect(() => {
    if (failures > 0) persist(Date.now(), draft.current);
  }, [failures, persist]);

  /* ------------------------------------------------------------------ edits */

  const editParagraph = useCallback(
    (id: string, text: string) => {
      setParagraphs((local) => {
        const next = local.map((paragraph) =>
          paragraph.id === id
            ? {
                ...paragraph,
                text,
                version: paragraph.version + 1,
                versionNonce: Math.floor(Math.random() * 2 ** 31),
              }
            : paragraph,
        );
        broadcast({ paragraphs: next });
        persist(Date.now(), { setId, title, paragraphs: next, checklist });
        return next;
      });
    },
    [broadcast, persist, setId, title, checklist],
  );

  const addParagraph = useCallback(() => {
    setParagraphs((local) => {
      const next = [...local, freshParagraph(focus)];
      broadcast({ paragraphs: next });
      persist(Date.now(), { ...draft.current, paragraphs: next });
      return next;
    });
  }, [broadcast, persist, focus]);

  const removeParagraph = useCallback(
    (id: string) => {
      setParagraphs((local) => {
        // Soft-deleted: removing it locally cannot remove it on the peer, who
        // would merge it straight back in on their next update.
        const next = local.map((paragraph) =>
          paragraph.id === id
            ? {
                ...paragraph,
                deleted: true,
                version: paragraph.version + 1,
                versionNonce: Math.floor(Math.random() * 2 ** 31),
              }
            : paragraph,
        );
        broadcast({ paragraphs: next });
        persist(Date.now(), { setId, title, paragraphs: next, checklist }, true);
        return next;
      });
    },
    [broadcast, persist, setId, title, checklist],
  );

  const setState = useCallback(
    (key: string, state: CriterionState) => {
      const next = { ...checklist, [key]: state };
      setChecklist(next);
      broadcast({ checklist: next });
      persist(Date.now(), { setId, title, paragraphs, checklist: next }, true);
    },
    [checklist, broadcast, persist, setId, title, paragraphs],
  );

  /* ---------------------------------------------------------------- history */

  const loadHistory = useCallback(() => {
    setHistoryNote(null);
    void listIaEeRevisionsAction({ roomId }).then(
      (rows) => setRevisions(rows),
      (failure) => {
        reloadIfDeployed(failure);
        setHistoryNote("The history could not be loaded. Try again in a moment.");
      },
    );
  }, [roomId]);

  const toggleHistory = useCallback(() => {
    const opening = !historyOpen;
    setHistoryOpen(opening);
    // Saved first, so the newest entry in the list is what is on screen now.
    if (opening) {
      flush();
      loadHistory();
    }
  }, [historyOpen, flush, loadHistory]);

  /**
   * Put a draft back, as ordinary edits: every paragraph not in it is
   * soft-deleted and every one in it is bumped, so the other browser's merge
   * accepts the restore instead of ignoring it.
   */
  const restore = useCallback(
    async (revision: Revision) => {
      if (!canEdit || !canRestore) return;
      if (!window.confirm("Replace the current draft with this one? The current text stays in the history.")) return;
      setRestoring(revision.id);
      setHistoryNote(null);
      try {
        const result = await restoreIaEeRevisionAction({ roomId, revisionId: revision.id });
        if (!result.ok) {
          setHistoryNote(result.error);
          return;
        }
        setTitle(result.title);
        broadcast({ title: result.title });
        setParagraphs((local) => {
          const next = restoreOnto(local, paragraphsFromText(result.body, local), nonce);
          broadcast({ paragraphs: next });
          persist(Date.now(), { ...draft.current, title: result.title, paragraphs: next }, true);
          return next;
        });
        setHistoryNote("Restored. The draft you replaced is still in the history.");
        loadHistory();
      } catch (failure) {
        reloadIfDeployed(failure);
        setHistoryNote("The draft could not be restored. Try again in a moment.");
      } finally {
        setRestoring(null);
      }
    },
    [canEdit, canRestore, roomId, broadcast, persist, loadHistory],
  );

  /**
   * A pending save goes on the way out, whatever the throttle says — and when
   * the tab is hidden, which is often the last moment a phone gives a page.
   * Depends on `flush` alone, so it runs on unmount, not on every keystroke.
   */
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHide);
      flush();
    };
  }, [flush]);

  /* ----------------------------------------------------------------- render */

  const shown = useMemo(
    () => (focus ? forCriterion(paragraphs, focus) : visible(paragraphs)),
    [paragraphs, focus],
  );
  const words = useMemo(() => wordCount(paragraphs), [paragraphs]);
  const note = wordCountNote(setId, words);
  const done = progress(set, checklist);
  const next = nextCriterion(set, checklist);

  if (!loaded && loadFailed) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 p-4 text-[length:var(--ac-text-sm)]">
        <span style={{ color: "var(--ac-ink-2)" }}>The draft did not open. Nothing in it has changed.</span>
        <button
          type="button"
          onClick={() => {
            setLoadFailed(false);
            setAttempt((n) => n + 1);
          }}
          className="rounded-[var(--ac-radius-sm)] border px-3 font-semibold"
          style={{ minHeight: 44, borderColor: "var(--ac-line-strong)" }}
        >
          Try again
        </button>
      </div>
    );
  }

  if (!loaded) {
    return (
      <p className="p-4 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        Opening the draft…
      </p>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 lg:flex-row">
      {/* ------------------------------------------------- the criterion list */}
      <aside
        className="flex max-h-56 min-h-0 shrink-0 flex-col gap-2 overflow-y-auto rounded-[var(--ac-radius)] border p-3 lg:max-h-none lg:w-72"
        style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
      >
        <div>
          <label htmlFor="iaee-set" className="sr-only">
            Which piece of work
          </label>
          <select
            id="iaee-set"
            value={setId}
            disabled={!canEdit}
            onChange={(event) => {
              setSetId(event.target.value);
              broadcast({ setId: event.target.value });
              persist(Date.now(), { ...draft.current, setId: event.target.value });
            }}
            className="min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
            style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
          >
            {CRITERION_SETS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
          {/* The guide and date, shown rather than buried: a checklist that
              silently describes a retired syllabus is worse than none. */}
          <p className="mt-1 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            {set.source} · check against the current guide
          </p>
        </div>

        <div>
          <div className="flex items-baseline justify-between">
            <span className="text-[length:var(--ac-text-xs)] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
              Progress
            </span>
            <span className="ac-num text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
              {done}% of {totalMarks(set)} marks
            </span>
          </div>
          <div
            className="mt-1 h-1.5 w-full overflow-hidden rounded-full"
            style={{ background: "var(--ac-surface-2)" }}
            role="progressbar"
            aria-valuenow={done}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Criteria completed, weighted by marks"
          >
            <div className="h-full" style={{ width: `${done}%`, background: "var(--ac-navy-500)" }} />
          </div>
        </div>

        <ul className="flex flex-col gap-1.5">
          {set.criteria.map((criterion) => {
            const state = checklist[criterion.key] ?? "not-started";
            const active = focus === criterion.key;
            return (
              <li key={criterion.key}>
                <button
                  type="button"
                  onClick={() => setFocus(active ? null : criterion.key)}
                  aria-pressed={active}
                  className="w-full rounded-[var(--ac-radius-sm)] border p-2 text-left"
                  style={{
                    borderColor: active ? "var(--ac-navy-500)" : "var(--ac-line)",
                    background: active ? "var(--ac-navy-50)" : "var(--ac-surface)",
                  }}
                >
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink)" }}>
                      {criterion.key} · {criterion.title}
                    </span>
                    <span className="ac-num shrink-0 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                      {criterion.marks}
                    </span>
                  </span>
                  <span className="mt-0.5 block text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
                    {criterion.looksFor}
                  </span>
                </button>

                <select
                  value={state}
                  disabled={!canEdit}
                  onChange={(event) => setState(criterion.key, event.target.value as CriterionState)}
                  aria-label={`${criterion.key} ${criterion.title} state`}
                  className="mt-1 min-h-11 w-full rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-xs)]"
                  style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }}
                >
                  {CRITERION_STATES.map((option) => (
                    <option key={option} value={option}>
                      {CRITERION_LABELS[option]}
                    </option>
                  ))}
                </select>
              </li>
            );
          })}
        </ul>

        {next && (
          <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
            {/* The biggest outstanding criterion, not the first — C is twelve
                marks and D is four, and a student should be sent to C. */}
            <span className="font-semibold">Worth the most now: </span>
            {next.key} · {next.title} ({next.marks} marks)
          </p>
        )}
      </aside>

      {/* ------------------------------------------------------------ the text */}
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="iaee-title" className="sr-only">
            Title
          </label>
          <input
            id="iaee-title"
            value={title}
            disabled={!canEdit}
            onChange={(event) => {
              setTitle(event.target.value);
              broadcast({ title: event.target.value });
              persist(Date.now(), { ...draft.current, title: event.target.value });
            }}
            placeholder="Research question or title"
            className="min-h-11 min-w-0 flex-1 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)]"
            style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
          />
          <span
            className="ac-num text-[length:var(--ac-text-xs)]"
            style={{ color: note.over ? "var(--ac-danger)" : "var(--ac-ink-3)" }}
            role={note.over ? "alert" : undefined}
          >
            {note.text}
          </span>
          <button
            type="button"
            onClick={toggleHistory}
            aria-expanded={historyOpen}
            aria-controls="iaee-history"
            className="min-h-11 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-xs)] font-semibold"
            style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)", background: "var(--ac-surface)" }}
          >
            {historyOpen ? "Hide history" : "History"}
          </button>
        </div>

        {failures > 0 && (
          <p role="alert" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-danger)" }}>
            Your last changes are not saved yet. Keep this open and it will try again.
          </p>
        )}

        {historyOpen && (
          <section
            id="iaee-history"
            aria-label="Draft history"
            className="flex max-h-64 flex-col gap-2 overflow-y-auto rounded-[var(--ac-radius-sm)] border p-2"
            style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface-2)" }}
          >
            {historyNote && (
              <p role="status" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
                {historyNote}
              </p>
            )}
            {revisions === null ? (
              <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                Loading the history…
              </p>
            ) : revisions.length === 0 ? (
              <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                No saved drafts yet. Drafts are kept from the first save, about every ten minutes of writing.
              </p>
            ) : (
              <ol className="flex flex-col gap-1.5">
                {revisions.map((revision) => (
                  <li
                    key={revision.id}
                    className="flex flex-wrap items-start justify-between gap-2 rounded-[var(--ac-radius-sm)] border p-2"
                    style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-[length:var(--ac-text-xs)] font-semibold" style={{ color: "var(--ac-ink)" }}>
                        <time dateTime={revision.at}>{new Date(revision.at).toLocaleString()}</time> · {revision.author}{" "}
                        · <span className="ac-num">{revision.words.toLocaleString()}</span> words
                      </p>
                      <p className="mt-0.5 break-words text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
                        {revision.preview || "Empty"}
                        {revision.preview.length >= 160 ? "…" : ""}
                      </p>
                    </div>
                    {canEdit && canRestore && (
                      <button
                        type="button"
                        onClick={() => void restore(revision)}
                        disabled={restoring !== null}
                        aria-label={`Restore the draft from ${new Date(revision.at).toLocaleString()}`}
                        className="min-h-11 shrink-0 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-40"
                        style={{ borderColor: "var(--ac-navy-500)", color: "var(--ac-navy-500)", background: "var(--ac-surface)" }}
                      >
                        {restoring === revision.id ? "Restoring…" : "Restore"}
                      </button>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </section>
        )}

        {focus && (
          <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
            Showing only what is tagged {focus}.{" "}
            <button type="button" onClick={() => setFocus(null)} className="underline">
              Show the whole draft
            </button>
          </p>
        )}

        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
          {shown.length === 0 ? (
            <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
              {focus
                ? "Nothing tagged to this criterion yet."
                : "Empty. Add a paragraph and tag it to the criterion it is working on."}
            </p>
          ) : (
            shown.map((paragraph) => (
              <div key={paragraph.id} className="flex flex-col gap-1">
                <textarea
                  value={paragraph.text}
                  // What the other screen keeps of a paragraph, so both hold the same text.
                  maxLength={MAX_PARAGRAPH_LENGTH}
                  disabled={!canEdit}
                  onChange={(event) => editParagraph(paragraph.id, event.target.value)}
                  rows={Math.min(14, Math.max(3, Math.ceil(paragraph.text.length / 90)))}
                  aria-label={`Paragraph${paragraph.criterion ? ` for criterion ${paragraph.criterion}` : ""}`}
                  className="w-full rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] leading-relaxed"
                  style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
                />
                {canEdit && (
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="sr-only" htmlFor={`tag-${paragraph.id}`}>
                      Criterion for this paragraph
                    </label>
                    <select
                      id={`tag-${paragraph.id}`}
                      value={paragraph.criterion ?? ""}
                      onChange={(event) => {
                        const key = event.target.value || null;
                        setParagraphs((local) => {
                          const nextList = local.map((item) =>
                            item.id === paragraph.id
                              ? {
                                  ...item,
                                  criterion: key,
                                  version: item.version + 1,
                                  versionNonce: Math.floor(Math.random() * 2 ** 31),
                                }
                              : item,
                          );
                          broadcast({ paragraphs: nextList });
                          persist(Date.now(), { ...draft.current, paragraphs: nextList });
                          return nextList;
                        });
                      }}
                      className="min-h-11 rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-xs)]"
                      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", color: "var(--ac-ink-2)" }}
                    >
                      <option value="">Not tagged</option>
                      {set.criteria.map((criterion) => (
                        <option key={criterion.key} value={criterion.key}>
                          {criterion.key} · {criterion.title}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => removeParagraph(paragraph.id)}
                      className="min-h-11 rounded-[var(--ac-radius-sm)] border px-2.5 text-[length:var(--ac-text-xs)]"
                      style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink-3)" }}
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        {canEdit && (
          <button
            type="button"
            onClick={addParagraph}
            className="min-h-11 rounded-[var(--ac-radius-sm)] px-3 text-[length:var(--ac-text-sm)] font-semibold"
            style={{ background: "var(--ac-navy-500)", color: "#fff" }}
          >
            Add a paragraph{focus ? ` for ${focus}` : ""}
          </button>
        )}
      </div>
    </div>
  );
}
