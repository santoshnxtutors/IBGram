"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Room, RoomEvent } from "livekit-client";

import {
  POLL_SHAPES,
  POLL_SHAPE_LABELS,
  MAX_QUESTION_LENGTH,
  type Poll,
  POLL_TOPIC,
  type PollMessage,
  type PollShape,
  castVote,
  closePoll,
  encodePollMessage,
  mayFire,
  newPoll,
  optionsOf,
  parsePollMessage,
  revealPoll,
  studentView,
  tally,
} from "@/lib/studio/polls";
import { fromStudent } from "@/lib/studio/channel";
import { roomKey } from "@/lib/studio/keys";
import { fromTutor } from "@/lib/studio/moderation";

import {
  closePollAction,
  openPollAction,
  revealPollAction,
  votePollAction,
} from "./poll-actions";
import { say, useRetell } from "./useRetell";

/**
 * Polls and exit quizzes.
 *
 * §7 T6: *"fire one in two keystrokes, see the distribution instantly, decide
 * whether the class sees it."*
 *
 * **Two keystrokes.** `T`, `A` or `C` picks a shape and puts the cursor in the
 * question box; Enter fires. There is no options editor, because building a
 * list of answers is the thing a tutor will not do with a class watching them
 * type. The three shapes cover what a lesson asks: a check, a question off a
 * paper, and "did that land".
 *
 * **Instantly.** Votes arrive over the data channel and are folded as they
 * come. Nothing waits for a round trip to the database.
 *
 * **Decide whether the class sees it.** The distribution is the tutor's until
 * they press *Show the class*. This is not a preference: in a class of two,
 * revealing that one answer was wrong names the student who gave it.
 *
 * ## Two rules that are easy to get wrong
 *
 * A vote is published with `destinationIdentities: [owner]` — to the tutor
 * alone. Every packet on a LiveKit topic reaches every participant by default,
 * so a broadcast vote would let any student with devtools tally the room, and
 * the reveal decision would be meaningless.
 *
 * `poll.open` carries no correct answer. The answer lives in the tutor's own
 * client until `poll.reveal`, for the same reason the markscheme is not in a
 * student's payload: a packet a browser receives is a packet a student can read.
 */

type Props = {
  room: Room;
  roomId: string;
  role: string;
  canModerate: boolean;
  /**
   * The panel is on screen, so its keys work. It stays mounted while hidden, to
   * keep receiving polls, and a stray `R` then showed the class the answers.
   */
  keysOn?: boolean;
  /** The tutor has asked something: the room brings this panel to the front, or nobody would know. */
  onAsked?: () => void;
};

export function Polls({ room, roomId, role, canModerate, keysOn = true, onAsked }: Props) {
  const me = room.localParticipant.identity;
  const iMayFire = canModerate && mayFire({ role, canPublish: true });
  /** A parent sitting in follows the question; the answers are the students'. */
  const iMayVote = role === "student";

  const [poll, setPoll] = useState<Poll | null>(null);
  /**
   * The distribution as the tutor published it, on a client that is not theirs.
   *
   * A student's `poll.votes` holds exactly one entry — their own — because
   * votes are addressed to the tutor alone, so `tally()` on a student's client
   * would report "1 answer" for the whole class. The aggregate therefore comes
   * from the `poll.reveal` packet rather than being recomputed, and it is only
   * ever counts: how many, never who.
   */
  const [published, setPublished] = useState<{ counts: readonly number[]; answer: number | null } | null>(
    null,
  );
  const [shape, setShape] = useState<PollShape | null>(null);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<number | null>(null);

  const questionRef = useRef<HTMLInputElement | null>(null);
  const decoder = useRef(new TextDecoder());
  /** The poll the data listener should act on; see the note in `onData`. */
  const latest = useRef<Poll | null>(null);
  /**
   * Written in an effect, not during render — see the same note in
   * `HandQueue`. A render that React discards would otherwise leave its write
   * behind in the ref. Read only from the data-channel handler, which runs
   * after commit.
   */
  useEffect(() => {
    latest.current = poll;
  }, [poll]);

  const publish = useCallback(
    // Addressed, when it is addressed. A vote reaches the tutor and nobody
    // else; everything else is for the whole room.
    (message: PollMessage, to?: string) => say(room, POLL_TOPIC, encodePollMessage(message), to),
    [room],
  );

  /* ---------------------------------------------------------------- receive */

  useEffect(() => {
    const onData = (
      payload: Uint8Array,
      participant?: { identity?: string; attributes?: Readonly<Record<string, string>> },
      _kind?: unknown,
      topic?: string,
    ) => {
      if (topic !== POLL_TOPIC) return;

      /**
       * The sender is LiveKit's participant record, never the payload.
       *
       * The SFU knows who sent a packet; the body is a claim. Trusting the
       * body here would let one student reveal another's answers by saying
       * they were the tutor.
       */
      const identity = participant?.identity;
      if (!identity) return;

      let message: PollMessage | null;
      try {
        message = parsePollMessage(JSON.parse(decoder.current.decode(payload)));
      } catch {
        // One bad frame must not take polls down for the rest of the lesson.
        return;
      }
      if (!message) return;

      if (message.kind === "poll.open") {
        /**
         * A new poll replaces whatever was on screen — so only the tutor's.
         *
         * The role is the one signed into the sender's token (`fromTutor`).
         * Accepted from anybody, a student could wipe the tutor's running
         * tally mid-quiz and put their own question on every screen. `owner`
         * is the sender's real identity, and only it may close or reveal.
         */
        if (!fromTutor(participant)) return;
        const opened = message;
        // Sent again to whoever reconnects, and they may have answered it already.
        if (latest.current?.id === opened.id) return;
        setPublished(null);
        setPoll(newPoll({ id: opened.id, shape: opened.shape, question: opened.question, owner: identity }));
        onAsked?.();
        return;
      }

      /**
       * Everything else is about the poll on screen, so it is checked against
       * `latest` — a ref, not the render's `poll`, because this listener is
       * registered once and would otherwise close over a stale value.
       */
      const current = latest.current;
      if (!current || current.id !== message.id) return;

      if (message.kind === "poll.vote") {
        // Votes are addressed to the owner. One arriving anywhere else is a
        // crafted packet, and counting it would hand a student the room's own
        // distribution. And only a student's seat counts, by the role signed
        // into its token: a parent's answer would be counted as the class's.
        if (current.owner !== me || !fromStudent(participant)) return;
        setPoll(castVote(current, identity, message.choice));
        return;
      }

      // Only the person who fired it may close it or show it to the class.
      if (identity !== current.owner) return;

      if (message.kind === "poll.close") {
        setPoll(closePoll(current));
        return;
      }

      // The owner's aggregate is authoritative: this client has never seen
      // anybody else's vote and cannot compute it.
      setPublished({ counts: message.counts, answer: message.answer });
      setPoll(closePoll(current));
    };

    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room, me, onAsked]);

  /* ---------------------------------------------------------------- the tutor */

  useRetell(room, (to) => {
    if (!poll) return;
    const { id, owner } = poll;
    if (owner !== me) {
      // Answered while this line was down: the tutor counts only what reached them.
      const choice = poll.votes.get(me);
      if (!to && poll.open && choice !== undefined) publish({ kind: "poll.vote", id, choice }, owner);
    } else if (poll.open) {
      publish({ kind: "poll.open", id, shape: poll.shape, question: poll.question }, to?.identity);
    } else {
      // Ignored by anybody who was never asked; it stops the rest answering one that is over.
      publish(
        poll.revealed ? { kind: "poll.reveal", id, counts: tally(poll), answer: poll.answer } : { kind: "poll.close", id },
        to?.identity,
      );
    }
  });

  const fire = useCallback(() => {
    if (!iMayFire || !shape) return;
    const text = question.trim();
    if (!text) return;

    const id = crypto.randomUUID();
    setPublished(null);
    setPoll(newPoll({ id, shape, question: text, owner: me, answer }));
    publish({ kind: "poll.open", id, shape, question: text });
    // The answer is persisted but never published — see the header.
    void openPollAction({ roomId, pollId: id, shape, question: text, answer });

    setShape(null);
    setQuestion("");
    setAnswer(null);
  }, [iMayFire, shape, question, answer, me, publish, roomId]);

  const stop = useCallback(() => {
    if (!poll || poll.owner !== me) return;
    setPoll(closePoll(poll));
    publish({ kind: "poll.close", id: poll.id });
    void closePollAction({ roomId, pollId: poll.id });
  }, [poll, me, publish, roomId]);

  const show = useCallback(() => {
    if (!poll || poll.owner !== me || poll.revealed) return;
    const counts = tally(poll);
    setPoll(revealPoll(poll));
    publish({ kind: "poll.reveal", id: poll.id, counts, answer: poll.answer });
    void revealPollAction({ roomId, pollId: poll.id, counts });
  }, [poll, me, publish, roomId]);

  const pick = useCallback((next: PollShape) => {
    setShape(next);
    setAnswer(null);
    // Two keystrokes: the shape key, then the question. The cursor arrives
    // without a click.
    requestAnimationFrame(() => questionRef.current?.focus());
  }, []);

  /* --------------------------------------------------------------- the student */

  const vote = useCallback(
    (choice: number) => {
      if (!poll || !poll.open || poll.owner === me || !iMayVote) return;
      setPoll(castVote(poll, me, choice));
      publish({ kind: "poll.vote", id: poll.id, choice }, poll.owner);
      void votePollAction({ roomId, pollId: poll.id, shape: poll.shape, choice });
    },
    [poll, me, iMayVote, publish, roomId],
  );

  /* -------------------------------------------------------------- keyboard */

  useEffect(() => {
    if (!iMayFire || !keysOn) return;
    const onKey = (event: KeyboardEvent) => {
      const key = roomKey(event);
      if (!key) return;

      for (const candidate of POLL_SHAPES) {
        if (key === POLL_SHAPE_LABELS[candidate].key) {
          event.preventDefault();
          pick(candidate);
          return;
        }
      }

      // `r` shows the class. Not destructive, but it is the one irreversible
      // step in this feature, so it only works on a poll you fired.
      if (key === "r" && poll && poll.owner === me && !poll.revealed) {
        event.preventDefault();
        show();
      }
    };

    // Capture, so an open Polls panel answers before the room does: `C` here is
    // a confidence check, not "go to chat", which would hide this panel.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [iMayFire, keysOn, pick, show, poll, me]);

  /* ------------------------------------------------------------------ render */

  const mine = poll?.owner === me;
  const counts = useMemo(() => (poll ? tally(poll) : []), [poll]);
  const theirs = poll && !mine ? studentView(poll, me) : null;

  return (
    <section
      className="flex w-full flex-col rounded-[var(--ac-radius)] border"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
      aria-label="Polls"
    >
      <h2
        className="border-b px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold"
        style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink)" }}
      >
        Ask the class
      </h2>

      {/* ------------------------------------------------------- the composer */}
      {iMayFire && (
        <div className="border-b p-3" style={{ borderColor: "var(--ac-line)" }}>
          <div className="flex flex-wrap gap-2">
            {POLL_SHAPES.map((candidate) => (
              <button
                key={candidate}
                type="button"
                onClick={() => pick(candidate)}
                aria-pressed={shape === candidate}
                className="flex-1 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold"
                style={{
                  minHeight: 44,
                  borderColor: shape === candidate ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
                  background: shape === candidate ? "var(--ac-navy-500)" : "var(--ac-surface)",
                  color: shape === candidate ? "#fff" : "var(--ac-ink)",
                }}
              >
                {POLL_SHAPE_LABELS[candidate].label}{" "}
                <kbd className="ac-num opacity-70">
                  {POLL_SHAPE_LABELS[candidate].key.toUpperCase()}
                </kbd>
              </button>
            ))}
          </div>

          {shape && (
            <>
              <input
                ref={questionRef}
                value={question}
                onChange={(event) => setQuestion(event.target.value.slice(0, MAX_QUESTION_LENGTH))}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    fire();
                  }
                  if (event.key === "Escape") setShape(null);
                }}
                placeholder="Type the question, then press Enter"
                aria-label="Poll question"
                className="mt-2 w-full rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
                style={{
                  minHeight: 44,
                  borderColor: "var(--ac-line-strong)",
                  background: "var(--ac-surface)",
                  color: "var(--ac-ink)",
                }}
              />

              <fieldset className="mt-2">
                <legend className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                  Mark the right answer to make this an exit quiz. Leave it blank to just ask.
                </legend>
                <div className="mt-1 flex flex-wrap gap-2">
                  {optionsOf(shape).map((option, index) => (
                    <button
                      key={option}
                      type="button"
                      onClick={() => setAnswer(answer === index ? null : index)}
                      aria-pressed={answer === index}
                      aria-label={`Right answer: ${option}`}
                      className="rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-xs)] font-semibold"
                      style={{
                        minHeight: 44,
                        borderColor: answer === index ? "var(--ac-navy-500)" : "var(--ac-line)",
                        background: answer === index ? "var(--ac-navy-50)" : "var(--ac-surface)",
                        color: "var(--ac-ink)",
                      }}
                    >
                      {answer === index ? `✓ ${option}` : option}
                    </button>
                  ))}
                </div>
              </fieldset>

              <button
                type="button"
                onClick={fire}
                disabled={!question.trim()}
                className="mt-2 w-full rounded-[var(--ac-radius-sm)] px-3 text-[length:var(--ac-text-sm)] font-semibold disabled:opacity-40"
                style={{ minHeight: 44, background: "var(--ac-navy-500)", color: "#fff" }}
              >
                Ask it
              </button>
            </>
          )}

          {!shape && (
            <p className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              Press <kbd className="ac-num">T</kbd>, <kbd className="ac-num">A</kbd> or{" "}
              <kbd className="ac-num">C</kbd>, type the question, press Enter. Nobody sees the
              answers until you show them.
            </p>
          )}
        </div>
      )}

      {/* ----------------------------------------------------------- the poll */}
      <div className="p-3">
        {!poll && (
          <p className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            {iMayFire
              ? "Nothing asked yet."
              : iMayVote
                ? "Your tutor has not asked anything yet. Your answer is only ever seen by them."
                : "The tutor has not asked anything yet."}
          </p>
        )}

        {poll && (
          <>
            <p className="text-[length:var(--ac-text-base)] font-semibold" style={{ color: "var(--ac-ink)" }}>
              {poll.question}
            </p>

            {/* The tutor's own view: the distribution, and the decision. */}
            {mine && (
              <>
                <p
                  role="status"
                  className="mt-1 text-[length:var(--ac-text-xs)]"
                  style={{ color: poll.revealed ? "var(--ac-ink-3)" : "var(--ac-warn)" }}
                >
                  {poll.revealed
                    ? "The class can see this."
                    : `Only you can see this — ${poll.votes.size} ${
                        poll.votes.size === 1 ? "answer" : "answers"
                      } in.`}
                </p>

                <ul className="mt-2 flex flex-col gap-1">
                  {optionsOf(poll.shape).map((option, index) => (
                    <li key={option} className="flex items-center gap-2">
                      <span
                        className="w-28 shrink-0 text-[length:var(--ac-text-sm)]"
                        style={{ color: "var(--ac-ink-2)" }}
                      >
                        {option}
                        {poll.answer === index && (
                          <span style={{ color: "var(--ac-ink-3)" }}> · right</span>
                        )}
                      </span>
                      <span
                        className="h-3 rounded-[var(--ac-radius-sm)]"
                        style={{
                          background: "var(--ac-navy-500)",
                          width: `${barWidth(counts[index] ?? 0, poll.votes.size)}%`,
                          minWidth: counts[index] ? 4 : 0,
                        }}
                      />
                      <span className="ac-num text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink)" }}>
                        {counts[index] ?? 0}
                      </span>
                    </li>
                  ))}
                </ul>

                <div className="mt-2 flex gap-2">
                  {poll.open && (
                    <button
                      type="button"
                      onClick={stop}
                      className="flex-1 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold"
                      style={{ minHeight: 44, borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)" }}
                    >
                      Stop taking answers
                    </button>
                  )}
                  {!poll.revealed && (
                    <button
                      type="button"
                      onClick={show}
                      className="flex-1 rounded-[var(--ac-radius-sm)] px-3 text-[length:var(--ac-text-sm)] font-semibold"
                      style={{ minHeight: 44, background: "var(--ac-navy-500)", color: "#fff" }}
                    >
                      Show the class <kbd className="ac-num opacity-70">R</kbd>
                    </button>
                  )}
                </div>
              </>
            )}

            {/* The student's view, built by the allow-list projection. */}
            {theirs && (
              <>
                <div className="mt-2 flex flex-col gap-2">
                  {theirs.options.map((option, index) => (
                    <button
                      key={option}
                      type="button"
                      onClick={() => vote(index)}
                      disabled={!theirs.open || !iMayVote}
                      aria-pressed={theirs.myChoice === index}
                      className="w-full rounded-[var(--ac-radius-sm)] border px-3 text-left text-[length:var(--ac-text-sm)] font-semibold disabled:opacity-60"
                      style={{
                        minHeight: 44,
                        borderColor:
                          theirs.myChoice === index ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
                        background: theirs.myChoice === index ? "var(--ac-navy-50)" : "var(--ac-surface)",
                        color: "var(--ac-ink)",
                      }}
                    >
                      {theirs.myChoice === index ? `✓ ${option}` : option}
                      {published && (
                        <span className="ac-num float-right" style={{ color: "var(--ac-ink-2)" }}>
                          {published.counts[index] ?? 0}
                        </span>
                      )}
                      {published?.answer === index && (
                        <span className="float-right mr-2" style={{ color: "var(--ac-ink-3)" }}>
                          right answer
                        </span>
                      )}
                    </button>
                  ))}
                </div>

                <p role="status" className="mt-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                  {published
                    ? `${total(published.counts)} ${
                        total(published.counts) === 1 ? "answer" : "answers"
                      } in the class.`
                    : !iMayVote
                      ? "Only students answer. You can follow the question here."
                      : theirs.myChoice === null
                      ? theirs.open
                        ? "Pick one. Only your tutor sees what you chose."
                        : "Answers are closed."
                      : "Answer sent. Only your tutor sees it, until they choose to show the class."}
                </p>
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function barWidth(count: number, of: number): number {
  if (of <= 0) return 0;
  return Math.round((count / of) * 100);
}

function total(counts: readonly number[]): number {
  return counts.reduce((sum, count) => sum + count, 0);
}
