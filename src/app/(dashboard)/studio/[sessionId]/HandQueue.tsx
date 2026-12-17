"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { type Room, RoomEvent } from "livekit-client";
import { MicOff } from "lucide-react";

import { CHANNEL_TOPIC, type HandState, handQueue, parseMessage } from "@/lib/studio/channel";
import { roomKey } from "@/lib/studio/keys";
import { reloadIfDeployed } from "@/lib/studio/poll";
import {
  MODERATION_TOPIC,
  type ModerationMessage,
  encodeModeration,
  fromTutor,
  mayLowerHandOf,
  mayMute,
  maySpotlight,
  nextSpotlight,
  parseModeration,
} from "@/lib/studio/moderation";

import { recordChannelAction } from "./actions";
import { muteParticipantAction, muteStudentsAction, spotlightAction } from "./poll-actions";
import { useKeptSignals } from "./useKeptSignals";
import { say, useRetell } from "./useRetell";

/**
 * The hand-raise queue, the spotlight and the moderator mute.
 *
 * §7 T6: *"Spotlight, mute, hand-raise queue — the ordinary controls,
 * keyboard-first."*
 *
 * The queue itself is `channel.ts`'s — `applyHand` folds the raises and
 * `handQueue` orders them longest-waiting first, which is the only fair order
 * and the reason re-raising does not send somebody to the back. This component
 * adds the one verb the tutor needs and the fold did not have: taking somebody
 * else's hand **down**, with `L`, because a queue the tutor cannot clear stops
 * being a queue by the third question.
 *
 * ## The three moderation acts are not the same kind of thing
 *
 * - **Lowering a hand** is bookkeeping. It travels over the data channel as
 *   `hand.clear`, naming the target, and `applyHand` is called with the
 *   target's identity rather than the sender's.
 * - **Spotlight** is a layout opinion imposed on every screen. Also the data
 *   channel, and `Classroom.tsx` reads it through `useSpotlight` below.
 * - **Mute** is a real power over another person, and `livekit-client` cannot
 *   do it: `setEnabled(false)` on a remote publication only stops the track
 *   reaching the caller. Wiring a Mute button to that would tell a tutor they
 *   had silenced a student the rest of the class can still hear. So it goes to
 *   the server, which holds the API secret and calls the SFU — and the
 *   microphone icon moves when the SFU says the track is muted, never because
 *   this component assumed it worked.
 *
 * **A student can never mute the tutor.** `mayMute` is checked here as a
 * courtesy so the UI does not offer what it cannot do, on the wire as a second
 * pass, and against database rows in `poll-actions.ts`, which is the one that
 * cannot be bypassed by editing a browser.
 */

/**
 * The slice of a participant this panel needs.
 *
 * Structural rather than imported, so `Classroom.tsx`'s own `Peer` type
 * satisfies it without being exported or duplicated.
 */
type Participantish = {
  identity: string;
  name: string;
  isLocal: boolean;
  muted: boolean;
};

type Props = {
  room: Room;
  roomId: string;
  /** "tutor" | "student" | "parent" | "staff" */
  role: string;
  /** From the token claim. Nothing here grants it. */
  canModerate: boolean;
  /** Everybody in the room, as `Classroom.tsx` already tracks them. */
  participants: readonly Participantish[];
  /** The current spotlight, from `useSpotlight`. */
  spotlight: string | null;
  /** Pin or clear the spotlight. From `useSpotlight`. */
  onSpotlight: (identity: string | null) => void;
  /** The panel is on screen, so its key works. Hidden, `L` took down a hand nobody was looking at. */
  keysOn?: boolean;
};

export function HandQueue({
  room,
  roomId,
  role,
  canModerate,
  participants,
  spotlight,
  onSpotlight,
  keysOn = true,
}: Props) {
  const me = room.localParticipant.identity;
  const actor = { identity: me, role, canModerate };

  const [hands, setHands] = useState<HandState>(new Map());
  // The queue as the room's record has it, so opening this rail mid-lesson
  // (it mounts only when shown) or reloading does not empty it.
  const moveHand = useKeptSignals(roomId, setHands);

  const nameOf = useCallback(
    (identity: string) =>
      identity === me
        ? "You"
        : (participants.find((peer) => peer.identity === identity)?.name ?? "Someone"),
    [participants, me],
  );

  /* ---------------------------------------------------------------- receive */

  useEffect(() => {
    const onData = (
      payload: Uint8Array,
      participant?: { identity?: string; attributes?: Readonly<Record<string, string>> },
      _kind?: unknown,
      topic?: string,
    ) => {
      if (topic !== CHANNEL_TOPIC && topic !== MODERATION_TOPIC) return;

      /**
       * The sender is LiveKit's participant record, never the payload. A hand
       * raised in somebody else's name is a student put on the spot by a peer.
       */
      const identity = participant?.identity;
      if (!identity) return;

      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        // A malformed frame is dropped, never thrown.
        return;
      }

      if (topic === CHANNEL_TOPIC) {
        const message = parseMessage(body);
        if (!message) return;
        if (message.kind !== "hand.raise" && message.kind !== "hand.lower") return;
        moveHand({ identity, kind: message.kind, at: message.at });
        return;
      }

      const moderation = parseModeration(body);
      if (!moderation || moderation.kind !== "hand.clear") return;
      // Only the tutor lowers somebody else's hand: the role signed into the
      // sender's token, not anything the packet says.
      if (!fromTutor(participant)) return;
      moveHand({ identity: moderation.target, kind: "hand.lower", at: Date.now() });
    };

    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room, moveHand]);

  /* ------------------------------------------------------------------ verbs */

  const lower = useCallback(
    (identity: string) => {
      if (!mayLowerHandOf({ identity: me, role, canModerate }, { identity })) return;
      say(room, MODERATION_TOPIC, encodeModeration({ kind: "hand.clear", target: identity }));
      moveHand({ identity, kind: "hand.lower", at: Date.now() });
      // Kept, so the hand stays down for anybody who reloads after this.
      void recordChannelAction({ roomId, kind: "hand.clear", target: identity });
    },
    [room, roomId, me, role, canModerate, moveHand],
  );

  const mute = useCallback(
    (identity: string) => {
      // The target's role is not knowable from a browser — the server checks
      // it against `StudioParticipant`, which is where the rule is enforced.
      if (!mayMute({ identity: me, role, canModerate }, { identity })) return;
      void muteParticipantAction({ roomId, identity });
    },
    [roomId, me, role, canModerate],
  );

  /** What the last "Mute students" did, in a number, until it would no longer be true. */
  const [muteNote, setMuteNote] = useState<string | null>(null);
  const [muting, setMuting] = useState(false);

  // Everybody but the tutors, at the SFU. Who is a tutor is the server's to
  // decide from the room's rows; this browser is told nobody's role. Null is
  // a class nobody could ask, never a quiet one.
  const muteStudents = useCallback(async () => {
    setMuting(true);
    const count = await muteStudentsAction({ roomId }).catch((failure: unknown) => {
      reloadIfDeployed(failure);
      return null;
    });
    setMuting(false);
    setMuteNote(
      count === null
        ? "Could not reach the class to mute it. Try again."
        : count === 0
          ? "No microphone needed muting."
          : `Muted ${count} ${count === 1 ? "person" : "people"}. They can unmute themselves.`,
    );
  }, [roomId]);

  useEffect(() => {
    if (!muteNote) return;
    const gone = window.setTimeout(() => setMuteNote(null), 6_000);
    return () => window.clearTimeout(gone);
  }, [muteNote]);

  const queue = handQueue(hands);
  const first = queue[0];

  /* -------------------------------------------------------------- keyboard */

  useEffect(() => {
    if (!keysOn) return;
    const onKey = (event: KeyboardEvent) => {
      // `L` takes the first hand down — one key, which is the whole point of a
      // queue the tutor is reading while talking.
      if (roomKey(event) === "l" && first) {
        event.preventDefault();
        lower(first);
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keysOn, first, lower]);

  /* ------------------------------------------------------------------ render */

  const others = participants.filter((peer) => !peer.isLocal);
  const iMayModerate = maySpotlight(actor);

  return (
    <section
      className="flex w-full flex-col rounded-[var(--ac-radius)] border"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
      aria-label="Hands and the room"
    >
      <h2
        className="border-b px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold"
        style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink)" }}
      >
        Hands up
      </h2>

      <ol className="flex flex-col" aria-live="polite">
        {queue.length === 0 && (
          <li className="px-3 py-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
            Nobody has a hand up.
          </li>
        )}
        {queue.map((identity, index) => (
          <li
            key={identity}
            className="flex items-center gap-2 border-b px-3 py-2 last:border-b-0"
            style={{
              borderColor: "var(--ac-line)",
              background: index === 0 ? "var(--ac-warn-50)" : "var(--ac-surface)",
            }}
          >
            {/* Longest-waiting first, and the position is a number as well as
                a position — colour never carries the meaning on its own. */}
            <span className="ac-num text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
              {index + 1}.
            </span>
            <span className="min-w-0 flex-1 truncate text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink)" }}>
              {nameOf(identity)}
              {index === 0 && <span style={{ color: "var(--ac-ink-3)" }}> · next</span>}
            </span>
            {iMayModerate && (
              <button
                type="button"
                onClick={() => lower(identity)}
                aria-label={`Take ${nameOf(identity)}'s hand down`}
                className="rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-xs)] font-semibold"
                style={{ minHeight: 44, borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)" }}
              >
                Done {index === 0 && <kbd className="ac-num opacity-70">L</kbd>}
              </button>
            )}
          </li>
        ))}
      </ol>

      {iMayModerate && (
        <>
          <h2
            className="border-y px-3 py-2 text-[length:var(--ac-text-sm)] font-semibold"
            style={{ borderColor: "var(--ac-line)", color: "var(--ac-ink)" }}
          >
            The room
          </h2>

          <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2" style={{ borderColor: "var(--ac-line)" }}>
            <button
              type="button"
              onClick={() => void muteStudents()}
              disabled={muting || !others.some((peer) => !peer.muted)}
              className="inline-flex items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-40"
              style={{ minHeight: 44, borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)" }}
            >
              <MicOff aria-hidden size={14} />
              {muting ? "Muting…" : "Mute students"}
            </button>
            {muteNote && (
              <p role="status" className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-2)" }}>
                {muteNote}
              </p>
            )}
          </div>

          <ul className="flex flex-col">
            {others.length === 0 && (
              <li className="px-3 py-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
                Nobody else is here yet.
              </li>
            )}
            {others.map((peer) => (
              <li
                key={peer.identity}
                className="flex flex-wrap items-center gap-2 border-b px-3 py-2 last:border-b-0"
                style={{ borderColor: "var(--ac-line)" }}
              >
                <span
                  className="min-w-0 flex-1 truncate text-[length:var(--ac-text-sm)]"
                  style={{ color: "var(--ac-ink)" }}
                >
                  {peer.name}
                  {peer.muted && <span style={{ color: "var(--ac-ink-3)" }}> · muted</span>}
                </span>

                <button
                  type="button"
                  onClick={() => onSpotlight(nextSpotlight(spotlight, peer.identity))}
                  aria-pressed={spotlight === peer.identity}
                  aria-label={
                    spotlight === peer.identity
                      ? `Stop showing ${peer.name} as the main tile`
                      : `Show ${peer.name} as the main tile for everybody`
                  }
                  className="rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-xs)] font-semibold"
                  style={{
                    minHeight: 44,
                    borderColor:
                      spotlight === peer.identity ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
                    background: spotlight === peer.identity ? "var(--ac-navy-500)" : "var(--ac-surface)",
                    color: spotlight === peer.identity ? "#fff" : "var(--ac-ink)",
                  }}
                >
                  {spotlight === peer.identity ? "Showing" : "Show to all"}
                </button>

                <button
                  type="button"
                  onClick={() => mute(peer.identity)}
                  disabled={peer.muted}
                  aria-label={`Mute ${peer.name}`}
                  className="rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-xs)] font-semibold disabled:opacity-40"
                  style={{ minHeight: 44, borderColor: "var(--ac-line-strong)", color: "var(--ac-ink)" }}
                >
                  Mute
                </button>
              </li>
            ))}
          </ul>

          <p className="px-3 py-2 text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            Muting switches their microphone off for everybody. They can turn it back on.
          </p>
        </>
      )}
    </section>
  );
}

/**
 * The spotlight, for `Classroom.tsx`.
 *
 * Called **once**, in `Classroom`, because that is where the main tile is
 * chosen — see the wiring note in the report. It subscribes to the moderation
 * topic, so a spotlight set by the tutor arrives on every screen, and it
 * returns the setter the panel's buttons call.
 *
 * The setter refuses for anybody without the moderation claim, broadcasts, and
 * records a `spotlight` row. Recorded because §5.7.8 named *"every moderation
 * action"* as part of the evidence that replaces a recording, and because "the
 * class spent forty minutes looking at one student" is a thing a parent may
 * one day ask about.
 */
export function useSpotlight({
  room,
  roomId,
  role,
  canModerate,
}: {
  room: Room;
  roomId: string;
  role: string;
  canModerate: boolean;
}): { spotlight: string | null; setSpotlight: (identity: string | null) => void } {
  const [spotlight, setSpotlightState] = useState<string | null>(null);
  const owner = useRef({ role, canModerate, identity: room.localParticipant.identity });
  /**
   * Written in an effect, not during render.
   *
   * Assigning a ref while rendering is unsafe under concurrent React: a render
   * can be started, thrown away and retried, and the discarded attempt's write
   * stays in the ref. This one is only ever READ inside the data-channel
   * handler below, which runs after commit, so an effect is both correct and
   * exactly as timely.
   */
  useEffect(() => {
    owner.current = { role, canModerate, identity: room.localParticipant.identity };
  }, [role, canModerate, room]);

  useEffect(() => {
    const onData = (
      payload: Uint8Array,
      participant?: { identity?: string; attributes?: Readonly<Record<string, string>> },
      _kind?: unknown,
      topic?: string,
    ) => {
      if (topic !== MODERATION_TOPIC) return;
      // The main tile is the tutor's call; a student's spotlight is dropped.
      if (!participant?.identity || !fromTutor(participant)) return;

      let message: ModerationMessage | null;
      try {
        message = parseModeration(JSON.parse(new TextDecoder().decode(payload)));
      } catch {
        return;
      }
      if (!message || message.kind !== "spotlight") return;
      setSpotlightState(message.target);
    };

    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room]);

  const setSpotlight = useCallback(
    (identity: string | null) => {
      if (!maySpotlight(owner.current)) return;
      say(room, MODERATION_TOPIC, encodeModeration({ kind: "spotlight", target: identity }));
      setSpotlightState(identity);
      void spotlightAction({ roomId, identity: identity ?? "" });
    },
    [room, roomId],
  );

  // Nobody pinned is said too: a tutor who reloads has nobody pinned, and the class still had.
  useRetell(room, (to) => {
    if (maySpotlight({ role, canModerate, identity: room.localParticipant.identity })) {
      say(room, MODERATION_TOPIC, encodeModeration({ kind: "spotlight", target: spotlight }), to?.identity);
    }
  });

  return { spotlight, setSpotlight };
}
