"use client";

import { type ReactNode, useEffect, useState } from "react";
import { type Room, RoomEvent } from "livekit-client";
import {
  CircleQuestionMark,
  Gauge,
  Hand,
  LogOut,
  Mic,
  MicOff,
  MonitorOff,
  MonitorUp,
  PhoneOff,
  ThumbsUp,
  Video,
  VideoOff,
} from "lucide-react";

import { GOT_IT, GOT_IT_EVERY_MS, SIGNAL_TOPIC, fromStudent, isGotIt } from "@/lib/studio/channel";

import { ClassTimer } from "./ClassTimer";
import { LessonClock } from "./LessonClock";
import { say } from "./useRetell";

/**
 * The bar along the bottom.
 *
 * Two things are deliberate here.
 *
 * **An observer sees no publish buttons at all**, rather than disabled ones.
 * A greyed-out microphone invites "why can't I unmute?" and implies the right
 * exists somewhere; the honest rendering for somebody whose token forbids
 * publishing is that those controls are not part of their classroom. The ban
 * itself is in the token and enforced by the SFU — this is only about the UI
 * not lying.
 *
 * **Ending the class asks first.** It disconnects everybody and cannot be
 * undone: `decideJoin` refuses `room-ended` before it checks the clock, so a
 * misclick 20 minutes in does not merely hide the room, it closes it. Leaving
 * does not ask, because leaving is recoverable — you press the link again.
 */

type Props = {
  canPublish: boolean;
  canModerate: boolean;
  micOn: boolean;
  camOn: boolean;
  sharing: boolean;
  connected: boolean;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onToggleShare: () => void;
  /** Their own hand. Absent for the tutor, who has nobody to raise it to. */
  onToggleHand?: () => void;
  handUp?: boolean;
  /**
   * No camera video in either direction. Offered to observers too: it is as
   * much about what somebody receives as about what they send.
   */
  lowBandwidth: boolean;
  /** The room switched it on for a sustained poor connection. */
  autoLowBandwidth?: boolean;
  onToggleLowBandwidth: () => void;
  onLeave: () => void;
  /** Resolves when the class has ended, or when it could not be ended. */
  onEndForAll: () => Promise<void>;
  /** The class's times, epoch ms, for the lesson clock. */
  startsAt?: number;
  endsAt?: number;
  /** For the class timer and a student's "Got it". Without it neither is drawn. */
  room?: Room;
  /** "tutor" | "student" | "parent" | "staff". Only a student says "Got it" or "I'm lost"; only the tutor hears it. */
  role?: string;
  /** Pin "I'm lost here" as this student's doubt, through `SidePanel`'s `lostRef`. */
  onLost?: () => void;
  /**
   * Full screen: the dock over the stage carries the microphone, the camera, a
   * hand, the clock and the way out. What only this bar has stays, as a row of
   * pills — the class timer, the tutor's "got it" line and a student's Got it
   * and I'm lost — each in its same place, so a running timer is not started
   * again and no signal is missed.
   */
  compact?: boolean;
};

function Button({
  label,
  icon,
  active,
  toggle,
  danger,
  disabled,
  onClick,
  title,
}: {
  label: string;
  /** The label stays the same on and off, so on is said as pressed. A label that flips (Mute/Unmute) says it itself. */
  toggle?: boolean;
  /** Beside the word, never instead of it. */
  icon?: ReactNode;
  active?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
  /** The longer explanation, on hover and to assistive technology. */
  title?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={toggle ? Boolean(active) : undefined}
      className="inline-flex items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 py-2.5 sm:gap-2 sm:px-4 text-[length:var(--ac-text-sm)] font-semibold transition-colors disabled:opacity-40"
      style={{
        borderColor: danger ? "var(--ac-danger)" : active ? "var(--ac-navy-500)" : "var(--ac-line-strong)",
        background: danger ? "var(--ac-danger-50)" : active ? "var(--ac-navy-500)" : "var(--ac-surface)",
        color: danger ? "var(--ac-danger)" : active ? "#fff" : "var(--ac-ink)",
        // 44px min target: this bar is used on phones, mid-lesson, in a hurry.
        minHeight: 44,
      }}
    >
      {icon}
      {label}
    </button>
  );
}

export function Controls({
  canPublish,
  canModerate,
  micOn,
  camOn,
  sharing,
  connected,
  onToggleMic,
  onToggleCam,
  onToggleShare,
  onToggleHand,
  handUp = false,
  lowBandwidth,
  autoLowBandwidth = false,
  onToggleLowBandwidth,
  onLeave,
  onEndForAll,
  startsAt,
  endsAt,
  room,
  role,
  onLost,
  compact = false,
}: Props) {
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [ending, setEnding] = useState(false);
  /** No phone's browser can share a screen, and there the button did nothing when pressed. */
  const canShare = typeof navigator.mediaDevices?.getDisplayMedia === "function";

  // Compact keeps every child in its slot (false where put away): React keeps
  // what stays by its place, and a slot that moved would remount the timer.
  return (
    <div
      className={`relative flex flex-wrap items-center justify-center gap-2 ${
        compact ? "empty:hidden" : "rounded-[var(--ac-radius)] border p-2"
      }`}
      style={compact ? undefined : { borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      {room && role === "tutor" && <GotIt room={room} />}
      {!compact && startsAt !== undefined && endsAt !== undefined && <LessonClock startsAt={startsAt} endsAt={endsAt} />}
      {room && <ClassTimer room={room} leads={canModerate && role === "tutor"} />}
      {canPublish && (
        <>
          {!compact && (
            <Button
              label={micOn ? "Mute" : "Unmute"}
              icon={micOn ? <Mic aria-hidden size={16} /> : <MicOff aria-hidden size={16} />}
              active={micOn}
              disabled={!connected}
              onClick={onToggleMic}
            />
          )}
          {/* Absent rather than disabled in low-bandwidth mode, for the same
              reason an observer has no publish buttons: the switch beside
              "Leave" is the way back to video, and it says so. */}
          {!compact && !lowBandwidth && (
            <Button
              label={camOn ? "Stop video" : "Start video"}
              icon={camOn ? <Video aria-hidden size={16} /> : <VideoOff aria-hidden size={16} />}
              active={camOn}
              disabled={!connected}
              onClick={onToggleCam}
            />
          )}
          {/**
            * "Share an app", not "Share screen".
            *
            * The board, the graph and the past paper are ALREADY on both
            * screens — they travel over the data channel, live, and need no
            * capture at all. A tutor who reads "Share screen" assumes that is
            * how the whiteboard gets to the student, and shares their whole
            * desktop to do something the product was already doing.
            *
            * So the label names what it is genuinely for: the things that are
            * not ours. The picker is asked for a window rather than the
            * desktop in `Classroom.tsx`, and the title says what will be
            * visible, because the one thing the browser will not tell them is
            * what their notifications look like to a fourteen-year-old.
            */}
          {!compact && canShare && (
            <Button
              label={sharing ? "Stop sharing" : "Share an app"}
              icon={sharing ? <MonitorOff aria-hidden size={16} /> : <MonitorUp aria-hidden size={16} />}
              active={sharing}
              disabled={!connected}
              onClick={onToggleShare}
              title={
                sharing
                  ? "Stop showing the other app"
                  : "Show a PDF or another app. The board, graph and past paper are already shared — you do not need this for them."
              }
            />
          )}
          {!compact && onToggleHand && (
            <Button
              label={handUp ? "Lower hand" : "Raise hand"}
              icon={<Hand aria-hidden size={16} />}
              active={handUp}
              disabled={!connected}
              onClick={onToggleHand}
            />
          )}
          {room && role === "student" && <Signals room={room} connected={connected} onLost={onLost} />}
        </>
      )}

      {!compact && !canPublish && (
        <p className="px-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          You are observing this class. The room cannot see or hear you.
        </p>
      )}

      {/**
        * A switch, both ways, because the pre-flight promised one: it turns
        * this on for a weak line and says it can be switched off here, and
        * it tells a borderline line to come here if the lesson feels rough.
        * Said in words while it is on, because the tiles alone would read
        * "Camera off" for cameras that are on and simply not being sent.
        */}
      {!compact && (
        <Button
          label="Low bandwidth"
          toggle
          icon={<Gauge aria-hidden size={16} />}
          active={lowBandwidth}
          onClick={onToggleLowBandwidth}
          title={
            lowBandwidth
              ? "On: no camera video in or out, so audio and the board stay smooth. Press to switch video back on."
              : "Turn camera video off in both directions if the lesson stutters. Audio and the board are unaffected."
          }
        />
      )}
      {!compact &&
        lowBandwidth &&
        (autoLowBandwidth ? (
          <p role="status" className="px-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
            Switched to audio and board because your connection dropped.{" "}
            <button type="button" onClick={onToggleLowBandwidth} className="font-semibold underline" style={{ minHeight: 44 }}>
              Turn video back on
            </button>
          </p>
        ) : (
          <p className="px-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
            Low-bandwidth mode: no camera video either way. Audio and the board are unaffected.
          </p>
        ))}

      {!compact && <span className="mx-1 hidden h-6 w-px sm:block" style={{ background: "var(--ac-line)" }} />}

      {!compact && <Button label="Leave" icon={<LogOut aria-hidden size={16} />} onClick={onLeave} />}

      {!compact &&
        canModerate &&
        (confirmEnd ? (
          <span className="flex items-center gap-2">
            <span className="text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
              End for everyone? This cannot be undone.
            </span>
            <Button
              // The board's last save goes first, which on a slow line takes a moment.
              label={ending ? "Ending…" : "Yes, end it"}
              danger
              disabled={ending}
              onClick={() => {
                setEnding(true);
                void onEndForAll().finally(() => setEnding(false));
              }}
            />
            <Button label="Cancel" disabled={ending} onClick={() => setConfirmEnd(false)} />
          </span>
        ) : (
          <Button label="End class" icon={<PhoneOff aria-hidden size={16} />} danger onClick={() => setConfirmEnd(true)} />
        ))}
    </div>
  );
}

/** How long "Your tutor has been told" stays, which is also how long before "I'm lost" can be pressed again. */
const TOLD_MS = 5_000;

/**
 * A student's two ways to say how the lesson is landing without interrupting it.
 *
 * "Got it" floats on the tutor's screen and is kept nowhere. "I'm lost" is a
 * doubt: it raises the tutor's Doubts badge and goes into the class record with
 * the board, so it is pinned by `SidePanel` like any typed one, retries and all.
 */
function Signals({ room, connected, onLost }: { room: Room; connected: boolean; onLost?: () => void }) {
  const [sent, setSent] = useState(false);
  const [told, setTold] = useState(false);

  useEffect(() => {
    if (!sent) return;
    const again = window.setTimeout(() => setSent(false), GOT_IT_EVERY_MS);
    return () => window.clearTimeout(again);
  }, [sent]);
  useEffect(() => {
    if (!told) return;
    const again = window.setTimeout(() => setTold(false), TOLD_MS);
    return () => window.clearTimeout(again);
  }, [told]);

  return (
    <>
      <Button
        label={sent ? "Sent" : "Got it"}
        icon={<ThumbsUp aria-hidden size={16} />}
        disabled={!connected || sent}
        title="Tell your tutor you understood"
        onClick={() => {
          say(room, SIGNAL_TOPIC, GOT_IT);
          setSent(true);
        }}
      />
      {onLost && (
        <Button
          label="I'm lost"
          icon={<CircleQuestionMark aria-hidden size={16} />}
          disabled={!connected || told}
          title="Tell your tutor you are lost. It is kept as a doubt, with the board as it is now."
          onClick={() => {
            onLost();
            setTold(true);
          }}
        />
      )}
      {told && (
        <p role="status" className="px-2 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
          Your tutor has been told.
        </p>
      )}
    </>
  );
}

/** How long a "Got it" floats on the tutor's screen. */
const GOT_IT_SHOWN_MS = 3_500;

/** "Asha got it", "Asha and Ben got it", "Asha, Ben and 3 others got it". */
function gotItLine(names: readonly string[]): string {
  if (names.length === 1) return `${names[0]} got it`;
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)} got it`;
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} others got it`;
}

/**
 * The students' "Got it", floating over the tutor's bar for a few seconds.
 *
 * One line however many say it, so a class answering at once is a sentence and
 * not a column over the board. Taken only from a student's seat, by the role
 * signed into their token, and once in three seconds from each, whatever their
 * browser does.
 */
function GotIt({ room }: { room: Room }) {
  const [shown, setShown] = useState<{ identity: string; name: string }[]>([]);

  useEffect(() => {
    const last = new Map<string, number>();
    const timers = new Set<number>();
    const onData = (
      payload: Uint8Array,
      participant?: { identity?: string; name?: string; attributes?: Readonly<Record<string, string>> },
      _kind?: unknown,
      topic?: string,
    ) => {
      const identity = participant?.identity;
      if (topic !== SIGNAL_TOPIC || !identity || !fromStudent(participant)) return;
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        return;
      }
      if (!isGotIt(body)) return;
      const now = Date.now();
      if (now - (last.get(identity) ?? -Infinity) < GOT_IT_EVERY_MS) return;
      last.set(identity, now);

      const one = { identity, name: participant?.name?.trim().split(/\s+/)[0] || "A student" };
      setShown((list) => [...list.filter((other) => other.identity !== identity), one]);
      const timer = window.setTimeout(() => {
        timers.delete(timer);
        setShown((list) => list.filter((other) => other !== one));
      }, GOT_IT_SHOWN_MS);
      timers.add(timer);
    };

    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [room]);

  if (shown.length === 0) return null;
  return (
    <div role="status" className="pointer-events-none absolute inset-x-0 bottom-full z-30 mb-2 flex justify-center px-2">
      <p
        className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[length:var(--ac-text-sm)] font-semibold motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2"
        style={{ borderColor: "var(--ac-line)", background: "var(--ac-ok-50)", color: "var(--ac-ink)" }}
      >
        <ThumbsUp aria-hidden size={16} />
        {gotItLine(shown.map((one) => one.name))}
      </p>
    </div>
  );
}
