"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Room, RoomEvent } from "livekit-client";

import {
  BREAKOUT_TOPIC,
  type BreakoutView,
  DEFAULT_BREAKOUT_MINUTES,
  MAX_GROUPS,
  MIN_GROUPS,
  canOfferBreakouts,
  formatRemaining,
  remainingSeconds,
} from "@/lib/studio/breakout";
import { fromTutor } from "@/lib/studio/moderation";
import { coalesce, startPoll } from "@/lib/studio/poll";

import {
  breakoutStateAction,
  joinBreakoutAction,
  openBreakoutsAction,
  recallBreakoutsAction,
} from "./ops-actions";

/**
 * Breakout rooms, with the timer everybody can see and the one key that ends them.
 *
 * ## Who moves whom
 *
 * The tutor opens, the tutor recalls, and the tutor hops between groups. A
 * student never chooses: when the state says breakouts are open and they have
 * been assigned, this component asks for their token and hands it straight to
 * the lead's room switch. There is no "join group 3" control for them, and
 * `joinBreakoutAction` would refuse it if there were.
 *
 * ## How it hears about a split
 *
 * The state lives in the event stream, which is also what makes a reconnect
 * land in the same group. Each client reads it once on mount; after that the
 * tutor rings `BREAKOUT_TOPIC` when they open or recall, and everybody reads
 * again at once. The frame says nothing — only a tutor's ring is answered, and
 * the answer comes from the server.
 *
 * The poll is the fallback for a missed ring, and it runs only while a split
 * is possible (three people or more) or one is open — never in a one-to-one,
 * which is most lessons and can never break out. It used to run every five
 * seconds for every participant in every lesson. A recall is also enforced at
 * the provider (`endRoom`), so a client that is not listening is disconnected
 * rather than left behind.
 *
 * ## It does not own the connection
 *
 * Swapping the live LiveKit room is `Classroom.tsx`'s job. This component
 * decides *when* and hands over the token: `onEnterBreakout` when the tutor
 * has split the class, `onRecall` when the breakout ends — by recall or by the
 * timer running out.
 *
 * ## It has to be MOUNTED for everybody
 *
 * Entering is an effect, so a student who never mounts this component is a
 * student who is never moved — which is exactly what happened for as long as
 * it lived inside the tutor's Ops rail. It renders `null` when there is
 * nothing to say, so `Classroom.tsx` mounts it beside the lobby, once, for
 * both roles, and the absence of a panel costs nothing.
 */

type Props = {
  /** The room this person is in now — the class, or their breakout. The doorbell rings here. */
  room: Room;
  roomId: string;
  /** The role from the join grant. */
  role: string;
  /** Everybody the room can see, this person included. */
  participantCount: number;
  onEnterBreakout: (entry: { token: string; url: string; providerRoomId: string }) => void;
  onRecall: () => void;
};

const CLOSED: BreakoutView = { open: false, groups: 0, endsAt: null, mine: null, assignments: [] };

/** The fallback poll. The tutor's ring is what makes a split feel instant. */
const POLL_MS = 15_000;
const MINUTE_CHOICES = [3, 5, 10, 15] as const;

export function Breakout({ room, roomId, role, participantCount, onEnterBreakout, onRecall }: Props) {
  const isTutor = role === "tutor";

  const [view, setView] = useState<BreakoutView>(CLOSED);
  const [groups, setGroups] = useState(MIN_GROUPS);
  const [minutes, setMinutes] = useState<number>(DEFAULT_BREAKOUT_MINUTES);
  const [busy, setBusy] = useState(false);
  /** Re-renders once a second so the countdown is a countdown. */
  const [, setTick] = useState(0);

  /**
   * Read the state again — one read at a time, whoever asks. A read that lands
   * after unmount sets state React ignores, so there is no liveness ref here
   * (one inside this closure fails the compiler's refs rule).
   */
  const refresh = useMemo(
    () =>
      coalesce(async () => {
        setView(await breakoutStateAction({ roomId }));
      }),
    [roomId],
  );

  // Once on mount: somebody arriving while a split is open has missed the ring.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** The tutor's ring, answered. Anybody else's is ignored, so a student cannot set the class polling. */
  useEffect(() => {
    const onData = (
      _payload: Uint8Array,
      participant?: { attributes?: Readonly<Record<string, string>> },
      _kind?: unknown,
      topic?: string,
    ) => {
      if (topic !== BREAKOUT_TOPIC || !fromTutor(participant)) return;
      void refresh();
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room, refresh]);

  /** Tell the room the split changed. The frame is empty; the server is the fact. */
  const ring = useCallback(() => {
    void room.localParticipant
      .publishData(new TextEncoder().encode("{}"), { reliable: true, topic: BREAKOUT_TOPIC })
      .catch(() => undefined);
  }, [room]);

  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 1_000);
    return () => clearInterval(timer);
  }, []);

  const left = remainingSeconds(view.endsAt ? new Date(view.endsAt) : null, new Date());
  /**
   * The timer is the ceiling, not a label.
   *
   * `foldBreakouts` applies the same rule server-side, so a tutor whose tab
   * died does not leave students in a side room until the provider's own
   * timeout. Here it means the countdown reaching zero IS the recall, with no
   * round trip to wait for.
   */
  const open = view.open && left > 0;

  /**
   * The fallback poll: only while a split could happen or is happening. It
   * ends with the lesson too — the room's end unmounts this, a dropped line
   * takes the count below three, and an open split ends with its own timer.
   */
  const watching = open || canOfferBreakouts(participantCount);
  useEffect(() => {
    if (!watching) return;
    return startPoll(refresh, POLL_MS);
  }, [watching, refresh]);

  /* --------------------------------------------------- entering and leaving */

  const wasOpen = useRef(false);

  useEffect(() => {
    if (open === wasOpen.current) return;

    if (!open) {
      wasOpen.current = false;
      onRecall();
      return;
    }

    // The tutor picks which group to visit, so the opening is theirs to act on
    // and nothing happens here until they press a group.
    if (isTutor) {
      wasOpen.current = true;
      return;
    }

    /**
     * Not assigned yet — look again on the next poll.
     *
     * Deliberately WITHOUT marking the opening as handled. `wasOpen` is a
     * latch, and latching here on a view that has the split but not yet this
     * student's place in it would leave them sitting in the class for the
     * whole breakout, with the countdown running and nobody able to see why.
     */
    if (view.mine === null) return;

    // Latched BEFORE the await, so a re-render while the token request is in
    // flight does not ask for a second one.
    wasOpen.current = true;

    void (async () => {
      const entry = await joinBreakoutAction({ roomId });
      if (entry) onEnterBreakout(entry);
    })();
  }, [open, isTutor, view.mine, roomId, onEnterBreakout, onRecall]);

  /* ------------------------------------------------------- tutor's controls */

  // Both read at once rather than waiting out the poll, and ring so the room does too.
  const recall = useCallback(async () => {
    if (!isTutor || busy) return;
    setBusy(true);
    await recallBreakoutsAction({ roomId });
    ring();
    await refresh();
    setBusy(false);
  }, [isTutor, busy, roomId, ring, refresh]);

  const openUp = useCallback(async () => {
    if (!isTutor || busy) return;
    setBusy(true);
    await openBreakoutsAction({ roomId, groups, minutes });
    ring();
    await refresh();
    setBusy(false);
  }, [isTutor, busy, roomId, groups, minutes, ring, refresh]);

  const visit = useCallback(
    async (index: number) => {
      const entry = await joinBreakoutAction({ roomId, index });
      if (entry) onEnterBreakout(entry);
    },
    [roomId, onEnterBreakout],
  );

  /**
   * One key, because a tutor who has to hunt for "bring everyone back" leaves
   * them in there. Ignored while a field has focus — a tutor typing "revise"
   * into the chat must not end the breakout on the first letter.
   */
  useEffect(() => {
    if (!isTutor || !open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "r" && event.key !== "R") return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) {
        return;
      }
      event.preventDefault();
      void recall();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isTutor, open, recall]);

  /* ------------------------------------------------------------------ render */

  if (open) {
    return (
      <section
        className="w-full rounded-[var(--ac-radius)] border p-3"
        style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
        aria-label="Breakout rooms"
      >
        {/* The countdown everybody in the breakout sees. */}
        <p role="status" className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink)" }}>
          Breakout ends in{" "}
          <span className="ac-num font-semibold">{formatRemaining(left)}</span>
          {view.mine !== null && <> · you are in group {view.mine}</>}
        </p>

        {isTutor && (
          <>
            <div className="mt-2 flex flex-wrap gap-2">
              {Array.from({ length: view.groups }, (_, index) => index + 1).map((index) => (
                <button
                  key={index}
                  type="button"
                  onClick={() => void visit(index)}
                  className="rounded-[var(--ac-radius-sm)] border px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold"
                  style={{
                    borderColor: "var(--ac-line-strong)",
                    background: "var(--ac-surface)",
                    color: "var(--ac-ink)",
                    minHeight: 44,
                  }}
                >
                  Visit group {index}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void recall()}
              disabled={busy}
              className="mt-2 w-full rounded-[var(--ac-radius-sm)] px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold disabled:opacity-40"
              style={{ background: "var(--ac-navy-500)", color: "#fff", minHeight: 44 }}
            >
              Bring everyone back — press R
            </button>
          </>
        )}
      </section>
    );
  }

  /**
   * Closed, and nothing to offer: this renders NOTHING.
   *
   * A student is never offered a split — `joinBreakoutAction` would refuse it
   * — and neither is a tutor whose class is too small for one. The size case
   * used to be a sentence explaining the floor, which was fine inside a rail
   * somebody had chosen to open; this panel now sits above the stage for the
   * whole lesson, and a permanent notice about a feature that cannot apply in
   * a 1-to-1 — which is most lessons — is clutter over the person teaching.
   * The control appears by itself when a third person joins.
   */
  if (!isTutor || !canOfferBreakouts(participantCount)) return null;

  return (
    <section
      className="w-full rounded-[var(--ac-radius)] border p-3"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
      aria-label="Breakout rooms"
    >
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <label
            htmlFor="breakout-groups"
            className="block text-[length:var(--ac-text-xs)]"
            style={{ color: "var(--ac-ink-3)" }}
          >
            Groups
          </label>
          <select
            id="breakout-groups"
            value={groups}
            onChange={(event) => setGroups(Number(event.target.value))}
            className="rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
            style={{
              borderColor: "var(--ac-line-strong)",
              background: "var(--ac-surface)",
              color: "var(--ac-ink)",
              minHeight: 44,
            }}
          >
            {Array.from({ length: MAX_GROUPS - MIN_GROUPS + 1 }, (_, i) => MIN_GROUPS + i).map(
              (count) => (
                <option key={count} value={count}>
                  {count}
                </option>
              ),
            )}
          </select>
        </div>

        <div>
          <label
            htmlFor="breakout-minutes"
            className="block text-[length:var(--ac-text-xs)]"
            style={{ color: "var(--ac-ink-3)" }}
          >
            Minutes
          </label>
          <select
            id="breakout-minutes"
            value={minutes}
            onChange={(event) => setMinutes(Number(event.target.value))}
            className="rounded-[var(--ac-radius-sm)] border px-2 text-[length:var(--ac-text-sm)]"
            style={{
              borderColor: "var(--ac-line-strong)",
              background: "var(--ac-surface)",
              color: "var(--ac-ink)",
              minHeight: 44,
            }}
          >
            {MINUTE_CHOICES.map((choice) => (
              <option key={choice} value={choice}>
                {choice}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={() => void openUp()}
          disabled={busy}
          className="flex-1 rounded-[var(--ac-radius-sm)] px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold disabled:opacity-40"
          style={{ background: "var(--ac-navy-500)", color: "#fff", minHeight: 44 }}
        >
          {busy ? "Opening…" : "Split into groups"}
        </button>
      </div>
    </section>
  );
}
