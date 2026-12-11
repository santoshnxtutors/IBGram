/**
 * Tutor dashboard — the states a surface can be in other than "has data".
 *
 * House rule from the brief: never a bare spinner where a skeleton of the real
 * shape would do, never an empty box where a sentence explaining the emptiness
 * would do.
 */
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * A grey bar the shape of the thing that is loading. `lines` is how many rows
 * of the real list this stands in for.
 */
export function Skeleton({
  lines = 3,
  height = 56,
  className,
  label = "Loading",
}: {
  lines?: number;
  /** Row height in px — match the row it replaces or the page jumps on load. */
  height?: number;
  className?: string;
  label?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-2", className)} role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">{label}</span>
      {Array.from({ length: Math.max(1, lines) }, (_, index) => (
        <span
          key={index}
          aria-hidden
          className="block w-full animate-pulse rounded-[var(--ac-radius)]"
          style={{ height, background: "var(--ac-surface-2)" }}
        />
      ))}
    </div>
  );
}

/**
 * Empty, explained. The title says what is missing, the sentence says why and
 * what fills it, and the action is the one thing that would.
 */
export function EmptyInvite({
  title,
  children,
  action,
  className,
}: {
  title: ReactNode;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn("rounded-[var(--ac-radius)] border px-5 py-6 md:px-6", className)}
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", boxShadow: "var(--tu-shadow-1, none)" }}
    >
      <p className="text-[16px] font-bold" style={{ color: "var(--ac-navy-900)", fontFamily: "var(--ac-font-display)" }}>
        {title}
      </p>
      <p className="mt-1 max-w-[58ch]" style={{ color: "var(--ac-ink-2)" }}>
        {children}
      </p>
      {action && <div className="mt-4 flex flex-wrap gap-2">{action}</div>}
    </div>
  );
}

/**
 * A failure in place, with the retry beside it. Never replaces the page — the
 * rest of a dashboard is still useful when one panel could not load.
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
      <span className="min-w-0 flex-1">{children}</span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 font-semibold underline underline-offset-2"
          style={{ color: "var(--ac-danger)" }}
        >
          Try again
        </button>
      )}
    </div>
  );
}

/**
 * The "a migration has not run" surface. Phases T1–T6 read tables that may not
 * exist yet on a given environment; catching P2021/P2022 by code and rendering
 * this beats a 500, and beats pretending the tutor has no data.
 */
export function NotMigrated({ what, className }: { what: string; className?: string }) {
  return (
    <div
      className={cn("rounded-[var(--ac-radius)] border px-4 py-3", className)}
      style={{ borderColor: "var(--ac-line-strong)", background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}
    >
      <p className="font-semibold" style={{ color: "var(--ac-ink)" }}>
        {what} is not switched on yet
      </p>
      <p className="mt-1">The database migration for this section has not run. Nothing is lost — it will fill in once it does.</p>
    </div>
  );
}
