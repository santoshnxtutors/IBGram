/**
 * Student dashboard — the states a surface can be in other than "has data".
 *
 * `Skeleton`, `EmptyInvite`, `InlineError` and `NotMigrated` are the tutor
 * surface's, unchanged: a loading skeleton and an explained empty do not
 * differ by audience. `Toast` is listed in studentplan.md §6 and has no
 * counterpart there, so it is built here.
 */
"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

export { Skeleton, EmptyInvite, InlineError, NotMigrated } from "@/components/tutor";

import { cn } from "@/lib/utils";

export type ToastTone = "ok" | "attention" | "danger";

/**
 * The confirmation that something happened, bottom-centre, self-dismissing.
 *
 * Two rules it exists to keep:
 *
 *   1. **It never carries information that is only here.** A toast is gone in
 *      four seconds and a student on a phone may be looking away. "Homework
 *      marked done" is a toast because the row it refers to has already
 *      changed; "Your payment failed" is NOT a toast, it is an `InlineError`
 *      on the thing that failed.
 *   2. **It announces itself.** `role="status"` with `aria-live="polite"`, so
 *      a screen-reader user is told the action worked. A silent toast is a
 *      confirmation that only sighted users receive.
 *
 * Sits above the bottom tab bar, not behind it — `bottom` clears the 56px bar
 * plus the home indicator, which is the defect a `bottom-4` would ship.
 */
export function Toast({
  message,
  tone = "ok",
  duration = 4000,
  onDone,
}: {
  message: ReactNode;
  tone?: ToastTone;
  /** Milliseconds. 0 keeps it until the caller clears it. */
  duration?: number;
  onDone?: () => void;
}) {
  /**
   * Visibility is DERIVED, not stored.
   *
   * The obvious version keeps a `shown` boolean and resets it to true in an
   * effect whenever `message` changes. That is what `react-hooks/set-state-in-effect`
   * forbids, and the rule is right: a setState during an effect is an extra
   * render pass, and under concurrent rendering the reset can land after the
   * paint that was supposed to show the new toast.
   *
   * Remembering which message was DISMISSED inverts it. A new message is
   * visible because it is not the dismissed one — no reset, no second render,
   * and the only setState is inside a timer callback, which is where a
   * setState belongs.
   */
  const [dismissed, setDismissed] = useState<ReactNode>(null);

  /**
   * Held in a ref so a caller passing a fresh arrow function on every render
   * does not restart the timer and leave the toast on screen for ever.
   *
   * Synced in an effect rather than assigned during render. A ref write
   * during render is not merely a lint complaint: React may discard or
   * reorder a render, and a ref mutated inside one can end up holding a
   * callback from a render that was thrown away.
   */
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  }, [onDone]);

  useEffect(() => {
    if (!duration || !message) return;
    const timer = setTimeout(() => {
      setDismissed(message);
      done.current?.();
    }, duration);
    return () => clearTimeout(timer);
  }, [message, duration]);

  if (!message || dismissed === message) return null;

  const edge = {
    ok: "var(--ac-green-600)",
    attention: "var(--ac-warn)",
    danger: "var(--ac-danger)",
  }[tone];

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 z-50 flex justify-center px-4"
      style={{ bottom: "calc(var(--student-tabs-h) + env(safe-area-inset-bottom) + 12px)" }}
    >
      <div
        className={cn(
          "pointer-events-auto flex max-w-[min(92vw,30rem)] items-center gap-3 rounded-[var(--ac-radius)] border py-3 pl-3 pr-4",
        )}
        style={{
          borderColor: "var(--ac-line)",
          background: "var(--ac-surface)",
          color: "var(--ac-ink)",
          boxShadow: "var(--ac-shadow-overlay)",
        }}
      >
        <span aria-hidden className="h-6 w-[3px] shrink-0 rounded-full" style={{ background: edge }} />
        <span className="min-w-0">{message}</span>
      </div>
    </div>
  );
}
