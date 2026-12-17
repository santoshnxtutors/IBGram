"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ConnectionState, type Room, RoomEvent } from "livekit-client";

import { MAX_MESSAGE_BYTES } from "@/lib/studio/board";
import { fromTutor } from "@/lib/studio/moderation";
import { reloadIfDeployed } from "@/lib/studio/poll";
import {
  EMPTY_VIEW,
  LEVELS,
  SUBJECTS,
  SUBJECT_LABELS,
  applyFrame,
  encodeFrame,
  openFrame,
  parseFrame,
  releaseFrame,
  searchQuestions,
  sessionsOf,
  type Level,
  type Markscheme,
  type PaperFilter,
  type PaperQuestion,
  type PaperView,
  type StudentQuestion,
  type Subject,
} from "@/lib/studio/pastpaper";
import { recall, remember } from "@/lib/studio/remember";

import {
  listPaperQuestionsAction,
  loadMarkschemeAction,
  openPaperAction,
  releaseMarkschemeAction,
} from "./paper-actions";
import { say, useRetell } from "./useRetell";

/**
 * Past-paper mode.
 *
 * §T6: *"pull a real paper by subject, level, session and question straight
 * onto the board. **The markscheme is visible to the tutor and hidden from the
 * student until released.**"*
 *
 * ## The markscheme never passes through this component on its way to a student
 *
 * Two pieces of state, deliberately not one. `view` is what both people see
 * and is built only from `"paper"` frames; `mine` is the markscheme the tutor
 * asked the server for, and nothing publishes it. Releasing it is a separate
 * server call that returns the bytes to broadcast at that moment — so until
 * the tutor presses the button, the student's browser has never received them.
 *
 * There is no `showMarkscheme` boolean anywhere in this file. A boolean would
 * mean the answers were already on the wire and a CSS class was hiding them.
 *
 * ## Mobile
 *
 * §T6: *"They cannot comfortably run past-paper mode, and the UI should say so
 * rather than offer a cramped version of it."* Below 640px the tutor gets one
 * honest line instead of the picker. A student can still read a question their
 * tutor put up — reading is not running it.
 */

const TOPIC = "paper";

export function PastPaper({
  room,
  roomId,
  role,
  canModerate,
  shown = true,
}: {
  room: Room;
  roomId: string;
  role: string;
  canModerate: boolean;
  /** Its tab has been opened. Before that it only listens: the frame is the only copy of a question. */
  shown?: boolean;
}) {
  /** The tutor drives this surface. The server re-checks; this only picks the UI. */
  const isTutor = role === "tutor" && canModerate;

  const [view, setView] = useState<PaperView>(EMPTY_VIEW);
  /** The question that was up when this tutor reloaded, until it is back. Its id, never its text. */
  const openKey = `ibgram.studio.paper.${roomId}`;
  const [kept, setKept] = useState(() => (isTutor ? recall(openKey) : null));
  const [questions, setQuestions] = useState<PaperQuestion[]>([]);
  /** The list could not be fetched; each Try again bumps `tries` to ask once more. */
  const [unlisted, setUnlisted] = useState(false);
  const [tries, setTries] = useState(0);
  const [filter, setFilter] = useState<PaperFilter>({});
  /** The tutor's own copy. Never published, never passed to a child as a prop. */
  const [mine, setMine] = useState<Markscheme | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /* --------------------------------------------------------------- the wire */

  useEffect(() => {
    const onData = (
      payload: Uint8Array,
      participant?: { attributes?: Readonly<Record<string, string>> },
      _k?: unknown,
      topic?: string,
    ) => {
      if (topic !== TOPIC) return;
      // Only the tutor puts a question up or releases a markscheme. A
      // student's frame would replace the question, or fake a release.
      if (!fromTutor(participant)) return;
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        // A malformed frame is dropped, never thrown: one bad packet must not
        // take past-paper mode down for the rest of the lesson.
        return;
      }
      const frame = parseFrame(raw);
      if (!frame) return;
      // `parseFrame` reads the question field by field, so a crafted frame
      // carrying extra properties cannot smuggle anything into state.
      setView((current) => applyFrame(current, frame));
      if (frame.t !== "release") setMine(null);
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room]);

  const publish = useCallback(
    (frame: Parameters<typeof encodeFrame>[0], to?: string) => {
      const body = encodeFrame(frame);
      if (new TextEncoder().encode(body).byteLength > MAX_MESSAGE_BYTES) {
        setError("That question is too long to send. Put it on the board instead.");
        return false;
      }
      say(room, TOPIC, body, to);
      return true;
    },
    [room],
  );

  /** In front of the class, and remembered for a tutor who reloads. */
  const put = useCallback(
    (question: StudentQuestion) => {
      const frame = openFrame(question);
      publish(frame);
      setView((current) => applyFrame(current, frame));
      remember(openKey, question.id);
    },
    [publish, openKey],
  );

  /** Taken down with the line down, so the class still has it. */
  const owedClose = useRef(false);

  useRetell(room, (to) => {
    if (!isTutor || kept) return;
    if (!view.question) {
      // Taken down while the line was. A newcomer has nothing to take down, and
      // a second tab of the tutor's knows of no question: it must not wipe the class's.
      if (!to && owedClose.current) publish({ t: "close" });
      if (!to) owedClose.current = false;
      return;
    }
    publish(openFrame(view.question), to?.identity);
    if (view.markscheme) publish(releaseFrame(view.markscheme), to?.identity);
  });

  // A tutor who reloads gets back the question the class still has in front of
  // it. Off the list, because opening it writes it into the class record again.
  useEffect(() => {
    if (!kept) return;
    let cancelled = false;
    void listPaperQuestionsAction({ roomId }).then(
      (listed) => {
        if (cancelled) return;
        setKept(null);
        const question = listed.find((one) => one.id === kept);
        if (question) put(question);
      },
      // Not got back: the tutor opens it again from the list, and meanwhile says what they have.
      () => !cancelled && setKept(null),
    );
    return () => {
      cancelled = true;
    };
  }, [kept, roomId, put]);

  /* ------------------------------------------------------------ the picker */

  useEffect(() => {
    if (!isTutor || !shown) return;
    let cancelled = false;
    void (async () => {
      // The catalogue is `server-only` so the markschemes beside these
      // questions are never in a browser bundle. This is the only way in.
      // A list that does not come is said, with Try again: it used to read
      // "Loading the practice sets…" for the rest of the lesson.
      const loaded = await listPaperQuestionsAction({ roomId }).catch((failure: unknown) => {
        reloadIfDeployed(failure);
        return null;
      });
      if (cancelled) return;
      if (loaded) setQuestions(loaded);
      setUnlisted(!loaded);
    })();
    return () => {
      cancelled = true;
    };
  }, [isTutor, shown, roomId, tries]);

  const sessions = useMemo(() => sessionsOf(questions), [questions]);
  const matches = useMemo(
    () => searchQuestions(questions, filter).slice(0, 40),
    [questions, filter],
  );

  /* ------------------------------------------------------------ the actions */

  // A call that fails is said, and leaves the buttons to press again: they
  // used to stay disabled until the page was reloaded.

  const open = useCallback(
    async (questionId: string) => {
      setBusy(true);
      setError(null);
      setMine(null);
      setConfirming(false);
      setKept(null);
      try {
        const question = await openPaperAction({ roomId, questionId });
        if (!question) {
          setError("That question could not be opened. Try another one.");
          return;
        }
        put(question);
      } catch (failure) {
        reloadIfDeployed(failure);
        setError("That question could not be opened. Check your connection and try again.");
      } finally {
        setBusy(false);
      }
    },
    [roomId, put],
  );

  const showToMe = useCallback(async () => {
    const questionId = view.question?.id;
    if (!questionId) return;
    setBusy(true);
    setError(null);
    try {
      const markscheme = await loadMarkschemeAction({ roomId, questionId });
      if (!markscheme) {
        setError("No markscheme is available for that question.");
        return;
      }
      setMine(markscheme);
    } catch (failure) {
      reloadIfDeployed(failure);
      setError("The markscheme could not be loaded. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }, [roomId, view.question?.id]);

  const release = useCallback(async () => {
    const questionId = view.question?.id;
    if (!questionId) return;
    setBusy(true);
    setError(null);
    try {
      const markscheme = await releaseMarkschemeAction({ roomId, questionId });
      if (!markscheme) {
        setError("The markscheme could not be released.");
        return;
      }
      const frame = releaseFrame(markscheme);
      if (!publish(frame)) return;
      setView((current) => applyFrame(current, frame));
    } catch (failure) {
      reloadIfDeployed(failure);
      setError("The markscheme could not be released. Check your connection and try again.");
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }, [roomId, view.question?.id, publish]);

  const takeDown = useCallback(() => {
    publish({ t: "close" });
    owedClose.current = room.state !== ConnectionState.Connected;
    setView(EMPTY_VIEW);
    setMine(null);
    setConfirming(false);
    remember(openKey, "");
  }, [publish, room, openKey]);

  /* ----------------------------------------------------------------- render */

  return (
    <section className="flex h-full flex-col gap-3" aria-label="Past-paper mode">
      {isTutor && (
        <>
          <p
            className="rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] sm:hidden"
            style={{
              borderColor: "var(--ac-line)",
              background: "var(--ac-surface-2)",
              color: "var(--ac-ink-2)",
            }}
          >
            Past-paper mode needs a bigger screen. Pick the question on a laptop or
            tablet — on a phone you can still talk, see the board and mark attendance.
          </p>

          <div className="hidden flex-col gap-2 sm:flex">
            <div className="flex flex-wrap gap-2">
              <Choice
                label="Subject"
                value={filter.subject ?? ""}
                onChange={(value) =>
                  setFilter((current) => ({
                    ...current,
                    subject: (value || null) as Subject | null,
                  }))
                }
                options={SUBJECTS.map((subject) => [subject, SUBJECT_LABELS[subject]])}
                anyLabel="Any subject"
              />
              <Choice
                label="Level"
                value={filter.level ?? ""}
                onChange={(value) =>
                  setFilter((current) => ({ ...current, level: (value || null) as Level | null }))
                }
                options={LEVELS.map((level) => [level, level])}
                anyLabel="HL or SL"
              />
              <Choice
                label="Set"
                value={filter.session ?? ""}
                onChange={(value) => setFilter((current) => ({ ...current, session: value || null }))}
                options={sessions.map((session) => [session, session])}
                anyLabel="Any set"
              />
              <label className="flex flex-col gap-1">
                <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                  Question
                </span>
                <input
                  value={filter.questionNumber ?? ""}
                  onChange={(event) =>
                    setFilter((current) => ({
                      ...current,
                      questionNumber: event.target.value || null,
                    }))
                  }
                  placeholder="4"
                  aria-label="Question number"
                  className="ac-num w-20 rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
                  style={{
                    borderColor: "var(--ac-line-strong)",
                    background: "var(--ac-surface)",
                    color: "var(--ac-ink)",
                    minHeight: 44,
                  }}
                />
              </label>
            </div>

            <input
              value={filter.query ?? ""}
              onChange={(event) =>
                setFilter((current) => ({ ...current, query: event.target.value || null }))
              }
              placeholder="Search the questions — induction, projectile, enthalpy"
              aria-label="Search the questions"
              className="w-full rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)]"
              style={{
                borderColor: "var(--ac-line-strong)",
                background: "var(--ac-surface)",
                color: "var(--ac-ink)",
                minHeight: 44,
              }}
            />

            <ul
              className="max-h-56 overflow-y-auto rounded-[var(--ac-radius-sm)] border"
              style={{ borderColor: "var(--ac-line)" }}
            >
              {matches.length === 0 ? (
                <li
                  className="px-3 py-3 text-[length:var(--ac-text-sm)]"
                  style={{ color: "var(--ac-ink-3)" }}
                >
                  {questions.length > 0 ? (
                    "Nothing matches. Clear a filter."
                  ) : unlisted ? (
                    <>
                      The practice sets could not be loaded.{" "}
                      <button
                        type="button"
                        onClick={() => {
                          setUnlisted(false);
                          setTries((n) => n + 1);
                        }}
                        className="font-semibold underline"
                        style={{ color: "var(--ac-ink-2)", minHeight: 44 }}
                      >
                        Try again
                      </button>
                    </>
                  ) : (
                    "Loading the practice sets…"
                  )}
                </li>
              ) : (
                matches.map((question) => (
                  <li key={question.id} style={{ borderTop: "1px solid var(--ac-line)" }}>
                    <button
                      type="button"
                      onClick={() => void open(question.id)}
                      disabled={busy}
                      className="flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left"
                      style={{
                        minHeight: 44,
                        background:
                          view.question?.id === question.id ? "var(--ac-navy-50)" : "transparent",
                      }}
                    >
                      <span
                        className="text-[length:var(--ac-text-sm)] font-semibold"
                        style={{ color: "var(--ac-ink)" }}
                      >
                        {question.topic}
                      </span>
                      <span
                        className="text-[length:var(--ac-text-xs)]"
                        style={{ color: "var(--ac-ink-3)" }}
                      >
                        {SUBJECT_LABELS[question.subject]} {question.level} · {question.session} ·{" "}
                        {question.paper} Q<span className="ac-num">{question.questionNumber}</span> ·{" "}
                        <span className="ac-num">{question.marks}</span> marks
                      </span>
                    </button>
                  </li>
                ))
              )}
            </ul>
          </div>
        </>
      )}

      {error && (
        <p
          role="alert"
          className="text-[length:var(--ac-text-xs)]"
          style={{ color: "var(--ac-danger)" }}
        >
          {error}
        </p>
      )}

      {/* --------------------------------------------------------- the question */}

      {view.question ? (
        <article
          className="rounded-[var(--ac-radius)] border p-3"
          style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
        >
          <header className="mb-2">
            <h3 className="text-[length:var(--ac-text-base)] font-semibold" style={{ color: "var(--ac-ink)" }}>
              {view.question.topic}
            </h3>
            <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              {SUBJECT_LABELS[view.question.subject]} {view.question.level} ·{" "}
              {view.question.session} · {view.question.paper} Q
              <span className="ac-num">{view.question.questionNumber}</span> ·{" "}
              <span className="ac-num">{view.question.marks}</span> marks
            </p>
          </header>
          <p
            className="whitespace-pre-wrap text-[length:var(--ac-text-sm)]"
            style={{ color: "var(--ac-ink)" }}
          >
            {view.question.text}
          </p>
        </article>
      ) : (
        <p role="status" className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          {isTutor
            ? "Pick a question and it appears for both of you."
            : "Your tutor hasn't put a question up yet."}
        </p>
      )}

      {/* ------------------------------------------------- the tutor's own copy */}

      {isTutor && view.question && (
        <div className="flex flex-col gap-2">
          {mine ? (
            <article
              className="rounded-[var(--ac-radius)] border p-3"
              style={{ borderColor: "var(--ac-warn)", background: "var(--ac-warn-50)" }}
            >
              <p
                className="mb-2 text-[length:var(--ac-text-xs)] font-semibold"
                style={{ color: "var(--ac-warn)" }}
              >
                Only you can see this — the student has not been sent it
              </p>
              <Scheme markscheme={mine} />
            </article>
          ) : (
            <button
              type="button"
              onClick={() => void showToMe()}
              disabled={busy}
              className="self-start rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold"
              style={{
                borderColor: "var(--ac-line-strong)",
                background: "var(--ac-surface)",
                color: "var(--ac-ink)",
                minHeight: 44,
              }}
            >
              Show markscheme to me
            </button>
          )}

          {view.markscheme ? (
            <p role="status" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
              Released — the student can see the markscheme for this question.
            </p>
          ) : confirming ? (
            <div
              className="flex flex-wrap items-center gap-2 rounded-[var(--ac-radius-sm)] border p-2"
              style={{ borderColor: "var(--ac-warn)", background: "var(--ac-warn-50)" }}
            >
              <span className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink)" }}>
                Send the markscheme to your student? You cannot unsend it.
              </span>
              <button
                type="button"
                onClick={() => void release()}
                disabled={busy}
                className="rounded-[var(--ac-radius-sm)] px-3 text-[length:var(--ac-text-sm)] font-semibold"
                style={{ background: "var(--ac-navy-500)", color: "#fff", minHeight: 44 }}
              >
                Yes, release it
              </button>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                className="rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)]"
                style={{
                  borderColor: "var(--ac-line-strong)",
                  background: "var(--ac-surface)",
                  color: "var(--ac-ink)",
                  minHeight: 44,
                }}
              >
                Keep it hidden
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="self-start rounded-[var(--ac-radius-sm)] px-3 text-[length:var(--ac-text-sm)] font-semibold"
              style={{ background: "var(--ac-navy-500)", color: "#fff", minHeight: 44 }}
            >
              Release to student
            </button>
          )}

          <button
            type="button"
            onClick={takeDown}
            className="self-start text-[length:var(--ac-text-xs)] underline"
            style={{ color: "var(--ac-ink-3)", minHeight: 44 }}
          >
            Take the question down
          </button>
        </div>
      )}

      {/* --------------------------------------------------- the released copy */}

      {view.markscheme && (
        <article
          className="rounded-[var(--ac-radius)] border p-3"
          style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface-2)" }}
        >
          <h4
            className="mb-2 text-[length:var(--ac-text-sm)] font-semibold"
            style={{ color: "var(--ac-ink)" }}
          >
            Markscheme ·{" "}
            <span className="ac-num">{view.markscheme.totalMarks}</span> marks
          </h4>
          <Scheme markscheme={view.markscheme} />
        </article>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ pieces */

function Scheme({ markscheme }: { markscheme: Markscheme }) {
  return (
    <>
      <ol className="flex flex-col gap-1.5">
        {markscheme.points.map((point, index) => (
          <li
            key={index}
            className="flex gap-2 text-[length:var(--ac-text-sm)]"
            style={{ color: "var(--ac-ink)" }}
          >
            <span
              className="ac-num shrink-0 rounded-[var(--ac-radius-sm)] border px-1.5 text-[length:var(--ac-text-xs)]"
              style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-ink-2)" }}
            >
              {point.marks} {point.marks === 1 ? "mark" : "marks"}
            </span>
            <span className="whitespace-pre-wrap">{point.text}</span>
          </li>
        ))}
      </ol>
      {markscheme.note && (
        <p
          className="mt-2 whitespace-pre-wrap text-[length:var(--ac-text-xs)]"
          style={{ color: "var(--ac-ink-2)" }}
        >
          {markscheme.note}
        </p>
      )}
    </>
  );
}

function Choice({
  label,
  value,
  onChange,
  options,
  anyLabel,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly (readonly [string, string])[];
  anyLabel: string;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
        {label}
      </span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-label={label}
        className="rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
        style={{
          borderColor: "var(--ac-line-strong)",
          background: "var(--ac-surface)",
          color: "var(--ac-ink)",
          minHeight: 44,
        }}
      >
        <option value="">{anyLabel}</option>
        {options.map(([optionValue, optionLabel]) => (
          <option key={optionValue} value={optionValue}>
            {optionLabel}
          </option>
        ))}
      </select>
    </label>
  );
}
