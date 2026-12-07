"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { type Room, RoomEvent } from "livekit-client";

import {
  describeWait,
  encodeLobbyFrame,
  LOBBY_TOPIC,
  type LobbyState,
  type QueueEntry,
  nextToAdmit,
  parseLobbyFrame,
  waitedMs,
} from "@/lib/studio/lobby";
import { coalesce, startPoll } from "@/lib/studio/poll";

import { admitLobbyAction, knockLobbyAction, lobbyStateAction } from "./lobby-actions";

/**
 * The door, on both sides of it.
 *
 * §7 T6: *"see who is waiting, admit with one key. Nobody appears in the room
 * unannounced; no student waits in silence."* One component, because the two
 * halves are one rule — a queue the tutor can clear in a keystroke is what
 * makes the student's wait short, and a waiting state that says something is
 * what makes the queue tolerable to be in.
 *
 * ## The server is the authority; the data channel is a doorbell
 *
 * The `"lobby"` topic carries one word: *something changed, read it again*.
 * Everything shown here — who is waiting, their name, whether you are in —
 * comes from `lobbyStateAction`. Two reasons, both load-bearing:
 *
 *   1. **The knock that matters most is the one nobody receives.** A student
 *      who arrives first publishes into an empty room. If the queue were built
 *      from wire frames, the tutor would connect to an empty list and the
 *      student would wait in exactly the silence this feature exists to end.
 *   2. **A name or an admission in a payload is a claim.** A student able to
 *      assert "I was admitted" is a student who admitted themselves.
 *
 * ## It polls only while somebody can still be at the door
 *
 * Every 10 seconds, on the tutor's side, while the server says somebody who
 * has to be let in has not been yet (`expecting`) and the tutor is connected.
 * The data channel gives an instant update whenever both people are already
 * connected; the poll exists for the student in the waiting room, who has no
 * connection to ring with. It also advances the wait labels, so it is not a
 * second timer.
 *
 * It used to poll for the whole lesson, from every tutor and — because an
 * admitted student's own knock un-admitted them — from every student too. Once
 * everybody expected is in, nobody can be waiting, and it stops.
 */

const POLL_MS = 10_000;

type Props = {
  room: Room;
  roomId: string;
  /** `StudioParticipant.role`. A tutor never knocks. */
  role: string;
  /** From the signed token claims. The server re-checks it before admitting. */
  canModerate: boolean;
  /** Connected to the room. A tutor who is not cannot let anybody in, so nothing polls. */
  connected: boolean;
};

const EMPTY: LobbyState = {
  waiting: [],
  admitted: false,
  startsAt: null,
  canAdmit: false,
  closed: false,
  expecting: false,
};

function startLine(startsAt: string | null, now: number): string {
  if (!startsAt) return "Your tutor will let you in shortly.";
  const at = new Date(startsAt);
  if (Number.isNaN(at.getTime())) return "Your tutor will let you in shortly.";

  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return at.getTime() > now ? `The class starts at ${time}.` : `The class was due to start at ${time}.`;
}

export function Lobby({ room, roomId, role, canModerate, connected }: Props) {
  const [state, setState] = useState<LobbyState>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [admitting, setAdmitting] = useState<string | null>(null);

  const read = useCallback(async () => {
    // No liveness ref: React ignores a late write after unmount, and a ref in
    // here fails the compiler's refs rule once `coalesce` wraps it.
    const next = await lobbyStateAction({ roomId });
    setState(next);
    setLoaded(true);
    setNow(Date.now());
  }, [roomId]);

  // One read at a time: a burst of knocks costs two reads, not one each.
  const refresh = useMemo(() => coalesce(read), [read]);

  /* ------------------------------------------------------------------ knock */

  /**
   * Announce the arrival once, for anybody who is not the tutor.
   *
   * An invisible observer knocks too. They never appear in the queue —
   * `waitingFrom` drops them — but the row is written, because §5.4's rule is
   * invisible to the room, never invisible to the audit. Somebody already let
   * in is not knocked back out: the server writes nothing for them, and then
   * there is no doorbell to ring either.
   */
  useEffect(() => {
    const knocks = role !== "tutor";

    async function announce() {
      if (knocks && (await knockLobbyAction({ roomId }))) {
        // A doorbell for anybody already connected. An observer's token
        // forbids publishing and the SFU drops it, hence the catch.
        void room.localParticipant
          .publishData(new TextEncoder().encode(encodeLobbyFrame({ kind: "knock" })), {
            reliable: true,
            topic: LOBBY_TOPIC,
          })
          .catch(() => undefined);
      }
      await refresh();
    }

    void announce();
  }, [room, roomId, role, refresh]);

  /* ---------------------------------------------------------------- receive */

  useEffect(() => {
    const onData = (payload: Uint8Array, _p: unknown, _k: unknown, topic?: string) => {
      if (topic !== LOBBY_TOPIC) return;
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        // A malformed frame is dropped, never thrown: one bad packet must not
        // take the door off its hinges for the rest of the lesson.
        return;
      }
      if (!parseLobbyFrame(raw)) return;
      void refresh();
    };

    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room, refresh]);

  /* ------------------------------------------------------------------- poll */

  /**
   * The tutor's side only, and only while somebody can still knock. Everybody
   * else hears the tutor's "admit" doorbell, which is all they need.
   *
   * `!state.canAdmit` keeps it going too: a tutor's token says they may admit,
   * so a read that says otherwise was a refusal — the session check failing
   * under load reads as "not yours" — not news that nobody is coming. Stopping
   * on it left a student at the door, unseen, for the rest of the lesson; the
   * waiting page has no connection to ring with.
   */
  const watching = loaded && connected && canModerate && !state.closed && (state.expecting || !state.canAdmit);
  useEffect(() => {
    if (!watching) return;
    return startPoll(refresh, POLL_MS);
  }, [watching, refresh]);

  /* ------------------------------------------------------------------ admit */

  const admit = useCallback(
    async (userId: string) => {
      setAdmitting(userId);
      await admitLobbyAction({ roomId, userId });
      // Tell the person on the other side at once rather than making them wait
      // out the poll. The frame is only a hint — their own read is the fact.
      void room.localParticipant
        .publishData(new TextEncoder().encode(encodeLobbyFrame({ kind: "admit" })), {
          reliable: true,
          topic: LOBBY_TOPIC,
        })
        .catch(() => undefined);
      await refresh();
      setAdmitting(null);
    },
    [room, roomId, refresh],
  );

  /**
   * `a` admits the longest waiter.
   *
   * One key, no modifier — §7 T6's standard is that *"a control that costs two
   * seconds a click costs a tutor an hour a month"*. **Disabled while typing**,
   * for the reason `Classroom.tsx` states: the chat box and the expression
   * field are in the same view, and a bare `a` that let somebody into the room
   * mid-sentence would be unusable. The check is on the focused element rather
   * than a flag, because a flag drifts out of step with what is focused.
   *
   * Admitting is not destructive and keeps no confirmation; removing somebody
   * is, and is not on a key at all.
   */
  useEffect(() => {
    if (!canModerate) return;

    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "a") return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;

      const target = event.target as HTMLElement | null;
      const typing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable === true;
      if (typing) return;

      const first = nextToAdmit(state.waiting);
      if (!first) return;
      event.preventDefault();
      void admit(first.userId);
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canModerate, state.waiting, admit]);

  /* ----------------------------------------------------------------- render */

  if (canModerate) {
    return (
      <section
        className="rounded-[var(--ac-radius)] border p-3"
        style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
        aria-labelledby="lobby-heading"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2
            id="lobby-heading"
            className="text-[length:var(--ac-text-sm)] font-semibold"
            style={{ color: "var(--ac-ink)" }}
          >
            Waiting to come in
            {state.waiting.length > 0 ? (
              <span className="ac-num" style={{ color: "var(--ac-ink-2)" }}>
                {" "}
                ({state.waiting.length})
              </span>
            ) : null}
          </h2>
          {state.waiting.length > 0 ? (
            <p className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
              Press <kbd>a</kbd> to let in whoever has waited longest
            </p>
          ) : null}
        </div>

        {state.waiting.length === 0 ? (
          <p
            role="status"
            className="mt-2 text-[length:var(--ac-text-sm)]"
            style={{ color: "var(--ac-ink-3)" }}
          >
            Nobody is waiting.
          </p>
        ) : (
          <ul className="mt-2 flex flex-col" role="status">
            {state.waiting.map((person, index) => (
              <li
                key={person.userId}
                className="flex flex-wrap items-center justify-between gap-2 border-t py-2"
                style={{ borderColor: "var(--ac-line)" }}
              >
                <span className="flex flex-col">
                  <span
                    className="text-[length:var(--ac-text-sm)] font-semibold"
                    style={{ color: "var(--ac-ink)" }}
                  >
                    {person.name}
                  </span>
                  <span
                    className="ac-num text-[length:var(--ac-text-xs)]"
                    style={{ color: "var(--ac-ink-2)" }}
                  >
                    {describeWait(waitedMs(person, now))}
                  </span>
                  <PreflightLine check={person.preflight ?? null} />
                </span>
                <button
                  type="button"
                  onClick={() => void admit(person.userId)}
                  disabled={admitting === person.userId}
                  // Starts with the visible words (WCAG 2.5.3, label in name):
                  // "Let Asha in" did not contain "Let in", so saying "click
                  // Let in" to voice control matched nothing.
                  aria-label={`Let in ${person.name}`}
                  aria-keyshortcuts={index === 0 ? "a" : undefined}
                  className="rounded-[var(--ac-radius-sm)] border px-4 text-[length:var(--ac-text-sm)] font-semibold disabled:opacity-40"
                  style={{
                    borderColor: "var(--ac-navy-500)",
                    background: "var(--ac-navy-500)",
                    color: "#fff",
                    minHeight: 44,
                  }}
                >
                  {admitting === person.userId ? "Letting in…" : index === 0 ? "Let in (a)" : "Let in"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  }

  // Already in, or never gated — an observer and a tutor are both `admitted`.
  // Nothing either before the first read: the default is not an answer.
  if (!loaded || state.admitted) return null;

  /**
   * The student's side. Deliberately not a spinner.
   *
   * A spinner says "something is happening" and nothing else, which is the
   * state that produces a phone call to support. This says who has been told,
   * when the class starts, and what to do — which is all a parent standing
   * behind the laptop actually wants to know.
   */
  return (
    <section
      className="mx-auto w-full max-w-md rounded-[var(--ac-radius)] border p-4"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
      aria-labelledby="waiting-heading"
      role="status"
    >
      <h2
        id="waiting-heading"
        className="text-[length:var(--ac-text-base)] font-semibold"
        style={{ color: "var(--ac-ink)" }}
      >
        You are in the waiting room
      </h2>
      <p className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
        {role === "parent" ? "The tutor has been told you are here." : "Your tutor has been told you are here."}{" "}
        {startLine(state.startsAt, now)}
      </p>
      <p className="mt-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
        Keep this page open — you will go straight in when they let you.
      </p>
    </section>
  );
}

const PREFLIGHT_TONE = {
  pass: { mark: "✓", colour: "var(--ac-ok)", word: "Device check passed" },
  unknown: { mark: "?", colour: "var(--ac-ink-3)", word: "Device check incomplete" },
  warn: { mark: "!", colour: "var(--ac-warn)", word: "Device check: weak" },
  fail: { mark: "✕", colour: "var(--ac-danger)", word: "Device check: problem" },
} as const;

/**
 * Their last pre-flight, one line, so a tutor knows "no microphone" before
 * letting somebody in rather than after five minutes of "can you hear me".
 */
function PreflightLine({ check }: { check: QueueEntry["preflight"] }) {
  if (!check) {
    return (
      <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
        No device check yet
      </span>
    );
  }
  const tone = PREFLIGHT_TONE[check.worst];
  return (
    <span className="text-[length:var(--ac-text-xs)] break-words" style={{ color: "var(--ac-ink-2)" }}>
      <span aria-hidden="true" className="mr-1 font-semibold" style={{ color: tone.colour }}>
        {tone.mark}
      </span>
      <span className="sr-only">{tone.word}: </span>
      {check.line}
      {check.thisClass ? "" : " (from an earlier class)"}
    </span>
  );
}
