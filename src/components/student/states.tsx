/**
 * Student dashboard — the states a surface can be in other than "has data"
 * (docs/designstudent.md §9).
 *
 * These were the tutor surface's, re-exported. The student surface owns them
 * now, for two reasons: the look (a lifted card with a glyph, not a dashed
 * console box), and the words — "the database migration for this section has
 * not run" is developer wording, and it was reaching families.
 */
"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertCircle, BookOpen, Clock3 } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * A soft block the shape of the thing that is loading. `lines` is how many
 * rows of the real list this stands in for; `height` must match the row it
 * replaces or the page jumps when data lands.
 */
export function Skeleton({
  lines = 3,
  height = 56,
  className,
  label = "Loading",
  hero = false,
}: {
  lines?: number;
  height?: number;
  className?: string;
  label?: string;
  /** Navy, for the Up next ticket's slot, so the page does not flash white to navy (§9). */
  hero?: boolean;
}) {
  return (
    <div className={cn("flex flex-col gap-2.5", className)} role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">{label}</span>
      {Array.from({ length: Math.max(1, lines) }, (_, index) => (
        <span
          key={index}
          aria-hidden
          className="block w-full animate-pulse rounded-[var(--ac-radius)]"
          style={{ height, background: hero ? "var(--st-hero)" : "var(--ac-surface-2)" }}
        />
      ))}
    </div>
  );
}

/**
 * Empty, explained: what is empty, why it matters, and the one action that
 * fills it. An empty screen is an invitation to act, never a dead end.
 */
export function EmptyInvite({
  title,
  children,
  action,
  icon,
  className,
}: {
  title: ReactNode;
  children: ReactNode;
  action?: ReactNode;
  /** A lucide glyph. Defaults to the open book from the logo. */
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("st-card flex flex-col gap-4 px-5 py-6 sm:flex-row sm:items-start sm:px-6", className)}>
      <span
        aria-hidden
        className="grid size-11 shrink-0 place-items-center rounded-full"
        style={{ background: "var(--ac-surface-2)", color: "var(--ac-navy-500)" }}
      >
        {icon ?? <BookOpen className="size-5" />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[length:var(--ac-text-lg)] font-bold" style={{ color: "var(--ac-ink)" }}>
          {title}
        </p>
        <p className="mt-1 max-w-[58ch]" style={{ color: "var(--ac-ink-2)" }}>
          {children}
        </p>
        {action && <div className="mt-4 flex flex-wrap gap-2">{action}</div>}
      </div>
    </div>
  );
}

/**
 * A failure in place, with the retry beside it. Never replaces the page — the
 * rest of the dashboard is still useful when one part could not load.
 */
export function InlineError({
  children,
  onRetry,
  className,
}: {
  children: ReactNode;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <div
      className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[var(--ac-radius)] border px-4 py-3", className)}
      style={{ borderColor: "var(--ac-danger)", background: "var(--ac-danger-50)", color: "var(--ac-danger)" }}
      role="alert"
    >
      <AlertCircle aria-hidden className="size-5 shrink-0" />
      <span className="min-w-0 flex-1 font-medium">{children}</span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="min-h-11 shrink-0 px-1 font-bold underline underline-offset-4"
          style={{ color: "var(--ac-danger)" }}
        >
          Try again
        </button>
      )}
    </div>
  );
}

/**
 * A part of the dashboard that is not switched on yet on this environment.
 * Said in the family's words: what is missing, and that nothing is lost.
 */
export function NotMigrated({ what, className }: { what: string; className?: string }) {
  // "Attendance isn't…" but "Your classes and packages aren't…".
  const plural = /,| and /.test(what) || /s$/i.test(what.trim());
  return (
    <div
      className={cn("flex items-start gap-3 rounded-[var(--ac-radius)] px-4 py-3.5", className)}
      style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}
    >
      <Clock3 aria-hidden className="mt-0.5 size-5 shrink-0" style={{ color: "var(--ac-navy-500)" }} />
      <p className="min-w-0">
        <span className="font-semibold" style={{ color: "var(--ac-ink)" }}>
          {what} {plural ? "aren’t" : "isn’t"} available yet.
        </span>{" "}
        {plural
          ? "They’ll appear here as soon as they’re switched on — nothing you’ve done is lost."
          : "It’ll appear here as soon as it’s switched on — nothing you’ve done is lost."}
      </p>
    </div>
  );
}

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
    ok: "var(--st-done)",
    attention: "var(--st-go)",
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
          "st-rise pointer-events-auto flex max-w-[min(92vw,30rem)] items-center gap-3 rounded-[var(--ac-radius)] border py-3.5 pl-3.5 pr-5 font-semibold",
        )}
        style={{
          borderColor: "var(--ac-line)",
          background: "var(--ac-surface)",
          color: "var(--ac-ink)",
          boxShadow: "var(--st-shadow-2)",
        }}
      >
        <span aria-hidden className="h-7 w-1 shrink-0 rounded-full" style={{ background: edge }} />
        <span className="min-w-0">{message}</span>
      </div>
    </div>
  );
}
