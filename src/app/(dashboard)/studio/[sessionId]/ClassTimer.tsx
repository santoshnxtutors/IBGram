"use client";

import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ConnectionState, type Room, RoomEvent } from "livekit-client";
import { Pause, Play, Timer as TimerIcon, TimerOff } from "lucide-react";

import {
  MAX_TIMER_MS,
  TIMER_MINUTES,
  TIMER_TOPIC,
  TIMES_UP_SECONDS,
  type Timer,
  type TimerFrame,
  WARN_SECONDS,
  clockText,
  msLeft,
  parseTimerFrame,
  secondsLeft,
  timerFrame,
  timerFrom,
} from "@/lib/studio/class-timer";
import { fromTutor } from "@/lib/studio/moderation";

import { say, useRetell } from "./useRetell";

/**
 * The class timer, in the bar along the bottom: the tutor sets it and every
 * screen counts it down (`class-timer.ts` says why the wire carries the time
 * left and not an end time).
 *
 * The clock is read four times a second, so the second shown turns within a
 * quarter of one of the tutor's, but the pill is drawn again only when that
 * second changes: a running timer costs one small render a second.
 */

const tick = (onChange: () => void) => {
  const timer = window.setInterval(onChange, 250);
  return () => window.clearInterval(timer);
};
const still = () => () => {};
const noTimerOnServer = () => null;

type Props = {
  room: Room;
  /** This is the tutor, who sets it. Everybody else takes it from a tutor only. */
  leads: boolean;
};

export function ClassTimer({ room, leads }: Props) {
  const [timer, setTimer] = useState<Timer | null>(null);
  const [picking, setPicking] = useState(false);
  /** A change made with the line down reached nobody, so it is said again when the line is back. */
  const owed = useRef(false);

  const seconds = useSyncExternalStore(
    timer?.running ? tick : still,
    () => (timer ? secondsLeft(timer, Date.now()) : null),
    noTimerOnServer,
  );

  // Gone a few seconds after "Time's up", on each screen by its own count.
  useEffect(() => {
    if (!timer?.running) return;
    const gone = window.setTimeout(() => setTimer(null), msLeft(timer, Date.now()) + TIMES_UP_SECONDS * 1000);
    return () => window.clearTimeout(gone);
  }, [timer]);

  useEffect(() => {
    const onData = (
      payload: Uint8Array,
      participant?: { attributes?: Readonly<Record<string, string>> },
      _kind?: unknown,
      topic?: string,
    ) => {
      // The role signed into the sender's token: one student may not run the class's clock.
      if (topic !== TIMER_TOPIC || !fromTutor(participant)) return;
      let frame: TimerFrame | null = null;
      try {
        frame = parseTimerFrame(JSON.parse(new TextDecoder().decode(payload)));
      } catch {
        return;
      }
      if (frame) setTimer(timerFrom(frame, Date.now()));
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room]);

  // Said only while there is one, so an idle timer adds nothing to a joining
  // student's first second. A stop the room never heard is said to it all the same.
  useRetell(room, (to) => {
    if (!leads) return;
    const frame = timerFrame(timer, Date.now());
    if (frame.left !== null || (!to && owed.current)) say(room, TIMER_TOPIC, JSON.stringify(frame), to?.identity);
    if (!to) owed.current = false;
  });

  const tell = (next: Timer | null) => {
    // Paused on the very last tick, it would sit at "Time's up" for good.
    const kept = next && next.left > 0 ? next : null;
    setTimer(kept);
    setPicking(false);
    say(room, TIMER_TOPIC, JSON.stringify(timerFrame(kept, Date.now())));
    owed.current = room.state !== ConnectionState.Connected;
  };

  const on = timer !== null && seconds !== null;
  const amber = on && seconds <= WARN_SECONDS;

  return (
    <>
      {on && (
        <span
          role="timer"
          className="ac-num inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-[length:var(--ac-text-sm)] font-semibold tabular-nums"
          style={{
            borderColor: amber ? "var(--ac-warn)" : "var(--ac-line-strong)",
            background: amber ? "var(--ac-warn-50)" : "var(--ac-surface-2)",
            color: amber ? "var(--ac-warn)" : "var(--ac-ink)",
          }}
        >
          <TimerIcon aria-hidden size={16} />
          <span className="sr-only">Class timer: </span>
          {seconds > 0 ? clockText(seconds) : "Time's up"}
          {!timer.running && seconds > 0 && <span style={{ color: "var(--ac-ink-3)" }}> paused</span>}
        </span>
      )}

      {leads &&
        (on ? (
          <>
            <TimerButton
              label="+1 min"
              title="Add a minute"
              onClick={() => {
                const now = Date.now();
                tell({ left: Math.min(MAX_TIMER_MS, Math.max(0, msLeft(timer, now)) + 60_000), running: timer.running, at: now });
              }}
            />
            {seconds > 0 &&
              (timer.running ? (
                <TimerButton
                  label="Pause"
                  icon={<Pause aria-hidden size={16} />}
                  title="Pause the timer"
                  onClick={() => {
                    const now = Date.now();
                    tell({ left: msLeft(timer, now), running: false, at: now });
                  }}
                />
              ) : (
                <TimerButton
                  label="Resume"
                  icon={<Play aria-hidden size={16} />}
                  title="Carry on counting down"
                  onClick={() => tell({ left: timer.left, running: true, at: Date.now() })}
                />
              ))}
            <TimerButton
              label="Stop"
              icon={<TimerOff aria-hidden size={16} />}
              title="Stop the timer for everybody"
              onClick={() => tell(null)}
            />
          </>
        ) : (
          <>
            <TimerButton
              label="Timer"
              icon={<TimerIcon aria-hidden size={16} />}
              expanded={picking}
              title="Count down a few minutes on every screen"
              onClick={() => setPicking(!picking)}
            />
            {picking && (
              <span role="group" aria-label="Timer length" className="contents">
                {TIMER_MINUTES.map((minutes) => (
                  <TimerButton
                    key={minutes}
                    label={`${minutes} min`}
                    onClick={() => tell({ left: minutes * 60_000, running: true, at: Date.now() })}
                  />
                ))}
              </span>
            )}
          </>
        ))}
    </>
  );
}

function TimerButton({
  label,
  icon,
  expanded,
  title,
  onClick,
}: {
  label: string;
  /** Beside the word, never instead of it. */
  icon?: ReactNode;
  /** Only on the button that opens the lengths. */
  expanded?: boolean;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-expanded={expanded}
      onClick={onClick}
      className="inline-flex min-h-11 items-center gap-1.5 rounded-[var(--ac-radius-sm)] border px-3 text-[length:var(--ac-text-sm)] font-semibold"
      style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)", color: "var(--ac-ink)" }}
    >
      {icon}
      {label}
    </button>
  );
}
