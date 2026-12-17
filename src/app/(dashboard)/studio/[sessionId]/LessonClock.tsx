"use client";

import { useSyncExternalStore } from "react";

/**
 * The lesson clock (§5.7.6 "in-class timer"): how far in, and how long left.
 *
 * Computed from the class's own times, never from when this tab opened, so a
 * student who rejoined at minute 40 sees the same clock as the tutor. Rendered
 * only after mount: the server's clock and the browser's differ, and a time in
 * the first paint is a hydration mismatch.
 *
 * `short` is the time left alone, for full screen, where the clock rides over
 * the stage with the controls and has a pill's width to say it in.
 */
export function lessonClockText(now: number, startsAt: number, endsAt: number, short = false): string {
  const minutes = (ms: number) => Math.max(0, Math.round(ms / 60_000));
  if (now < startsAt) return `Starts in ${minutes(startsAt - now)} min`;
  if (now <= endsAt) {
    return short ? `${minutes(endsAt - now)} min left` : `${minutes(now - startsAt)} min in · ${minutes(endsAt - now)} min left`;
  }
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

export function LessonClock({ startsAt, endsAt, short = false }: { startsAt: number; endsAt: number; short?: boolean }) {
  const now = useSyncExternalStore<number | null>(tick, nowSnapshot, noClockOnServer);

  if (now === null || !Number.isFinite(startsAt) || !Number.isFinite(endsAt)) return null;
  const over = now > endsAt;
  return (
    <span
      role="timer"
      aria-live="off"
      className={`ac-num inline-flex min-h-11 items-center tabular-nums ${
        short
          ? "rounded-full border px-3 text-[length:var(--ac-text-xs)] font-semibold shadow-md"
          : "px-2 text-[length:var(--ac-text-sm)]"
      }`}
      style={{
        color: over ? "var(--ac-warn)" : short ? "var(--ac-ink-2)" : "var(--ac-ink-3)",
        ...(short ? { borderColor: "var(--ac-line-strong)", background: "var(--ac-surface)" } : {}),
      }}
    >
      {lessonClockText(now, startsAt, endsAt, short)}
    </span>
  );
}
