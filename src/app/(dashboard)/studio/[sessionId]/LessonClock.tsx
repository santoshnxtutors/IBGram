"use client";

import { useSyncExternalStore } from "react";

/**
 * The lesson clock (§5.7.6 "in-class timer"): how far in, and how long left.
 *
 * Computed from the class's own times, never from when this tab opened, so a
 * student who rejoined at minute 40 sees the same clock as the tutor. Rendered
 * only after mount: the server's clock and the browser's differ, and a time in
 * the first paint is a hydration mismatch.
 */
export function lessonClockText(now: number, startsAt: number, endsAt: number): string {
  const minutes = (ms: number) => Math.max(0, Math.round(ms / 60_000));
  if (now < startsAt) return `Starts in ${minutes(startsAt - now)} min`;
  if (now <= endsAt) return `${minutes(now - startsAt)} min in · ${minutes(endsAt - now)} min left`;
  return `Over by ${minutes(now - endsAt)} min`;
}

const TICK_MS = 15_000;
const tick = (onChange: () => void) => {
  const timer = window.setInterval(onChange, TICK_MS);
  return () => window.clearInterval(timer);
};
// Floored to the tick, so two reads in one render agree (a raw Date.now() would not).
const nowSnapshot = () => Math.floor(Date.now() / TICK_MS) * TICK_MS;
const noClockOnServer = () => null;

export function LessonClock({ startsAt, endsAt }: { startsAt: number; endsAt: number }) {
  const now = useSyncExternalStore<number | null>(tick, nowSnapshot, noClockOnServer);

  if (now === null || !Number.isFinite(startsAt) || !Number.isFinite(endsAt)) return null;
  const over = now > endsAt;
  return (
    <span
      role="timer"
      aria-live="off"
      className="ac-num inline-flex min-h-11 items-center px-2 text-[length:var(--ac-text-sm)] tabular-nums"
      style={{ color: over ? "var(--ac-warn)" : "var(--ac-ink-3)" }}
    >
      {lessonClockText(now, startsAt, endsAt)}
    </span>
  );
}
