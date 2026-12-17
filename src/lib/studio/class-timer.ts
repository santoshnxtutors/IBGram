/**
 * The class timer: "three minutes on this one", on every screen at once.
 *
 * What crosses the wire is how long is LEFT and whether it is running, never
 * the moment it ends. An end time is a reading of the tutor's clock, and a
 * student whose laptop runs two minutes slow would watch a timer two minutes
 * wrong. The time left reads the same on every clock, and each screen counts
 * it down on its own from the moment the frame arrived.
 *
 * Pure on purpose: no React, no LiveKit.
 */

/** Its own topic, one per feature, as the board and the polls have. */
export const TIMER_TOPIC = "timer";

/** What the tutor picks from. */
export const TIMER_MINUTES = [1, 3, 5, 10, 15] as const;

/** A ceiling, for a tutor pressing "+1 min" and for a hostile frame alike. */
export const MAX_TIMER_MS = 60 * 60_000;

/** The pill turns amber for the last ten seconds. */
export const WARN_SECONDS = 10;

/** How long "Time's up" stays before the pill goes. */
export const TIMES_UP_SECONDS = 5;

/** A timer on this screen: what was left at `at`, by this device's clock, and whether it was counting down. */
export type Timer = { left: number; running: boolean; at: number };

/** A timer on the wire. No `left` is no timer. */
export type TimerFrame = { left: number | null; running: boolean };

/** Milliseconds left at `now`; below zero once it has run out. */
export function msLeft(timer: Timer, now: number): number {
  return timer.running ? timer.left - (now - timer.at) : timer.left;
}

/** Whole seconds left, rounded up, so 0:00 shows at the moment it ends and not a second early. */
export function secondsLeft(timer: Timer, now: number): number {
  return Math.ceil(msLeft(timer, now) / 1000);
}

/**
 * What to tell the class. One that has run out is no timer: somebody arriving
 * ten minutes after it ended is not shown "Time's up".
 */
export function timerFrame(timer: Timer | null, now: number): TimerFrame {
  const left = timer ? Math.round(msLeft(timer, now)) : 0;
  return timer && left > 0 ? { left, running: timer.running } : { left: null, running: false };
}

/** A frame as this screen's timer, counted from when it arrived. */
export function timerFrom(frame: TimerFrame, now: number): Timer | null {
  return frame.left === null ? null : { left: frame.left, running: frame.running, at: now };
}

/** A frame off the wire, or null. Never throws: one bad frame must not take the timer down. */
export function parseTimerFrame(raw: unknown): TimerFrame | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { left, running } = raw as { left?: unknown; running?: unknown };
  if (left === null) return { left: null, running: false };
  if (typeof left !== "number" || !Number.isFinite(left) || left <= 0 || typeof running !== "boolean") return null;
  return { left: Math.min(Math.round(left), MAX_TIMER_MS), running };
}

/** "m:ss". */
export function clockText(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
