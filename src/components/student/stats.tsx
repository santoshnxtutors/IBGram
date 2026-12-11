/**
 * Student dashboard — figures (docs/designstudent.md §6.3, §7).
 *
 * `MetricRail` keeps the tutor rail's props, so every page that passes it
 * `metrics` keeps working, but draws them as separate lifted cards with the
 * figure in the display face — not one hairline band of 11px capitals.
 *
 * `StatChips` is Home's lighter version: three facts in one line under the
 * greeting, where four tiles used to push the next class down the screen.
 *
 * Presentational only — safe in a server or a client component.
 */
import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";

import { cn } from "@/lib/utils";

import { Skeleton } from "./states";

export type Metric = {
  id: string;
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  href?: string;
  /** Something is waiting on the student. Shown as an orange dot by the label — never orange text. */
  tone?: "default" | "attention";
};

/** Whole class names, so Tailwind can see them. */
const COLUMNS: Record<number, string> = {
  1: "grid-cols-1",
  2: "grid-cols-2",
  3: "grid-cols-2 sm:grid-cols-3",
  4: "grid-cols-2 lg:grid-cols-4",
};

function Cell({ metric }: { metric: Metric }) {
  const body = (
    <>
      <span className="flex min-w-0 items-center gap-2">
        {metric.tone === "attention" && (
          <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: "var(--st-go)" }} />
        )}
        <span className="min-w-0 truncate text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
          {metric.label}
        </span>
        {metric.tone === "attention" && <span className="sr-only">(needs you)</span>}
        {metric.href && (
          <ArrowUpRight aria-hidden className="ml-auto size-4 shrink-0" style={{ color: "var(--ac-ink-3)" }} />
        )}
      </span>
      <span
        className="st-display mt-2 block text-[1.75rem] font-bold leading-none"
        style={{ color: "var(--ac-navy-900)" }}
      >
        {metric.value}
      </span>
      {metric.hint && (
        <span className="mt-1.5 block truncate text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-3)" }}>
          {metric.hint}
        </span>
      )}
    </>
  );

  const shared = "st-card block min-w-0 px-4 py-4";
  return metric.href ? (
    <Link href={metric.href} className={cn(shared, "st-card-link")}>
      {body}
    </Link>
  ) : (
    <div className={shared}>{body}</div>
  );
}

export function MetricRail({
  metrics,
  loading,
  className,
}: {
  metrics: Metric[];
  loading?: boolean;
  className?: string;
}) {
  if (loading) return <Skeleton lines={1} height={104} className={className} label="Loading your numbers" />;
  if (!metrics.length) return null;

  return (
    <div className={cn("grid gap-3", COLUMNS[Math.min(metrics.length, 4)] ?? COLUMNS[4], className)}>
      {metrics.map((metric) => (
        <Cell key={metric.id} metric={metric} />
      ))}
    </div>
  );
}

export type StatChip = {
  id: string;
  /** The figure, bold. */
  value: ReactNode;
  /** The words after it: "classes this week". */
  label: string;
  href?: string;
};

/** "3 classes this week · 6 sessions left · 92% attendance", as tappable chips. */
export function StatChips({ items, className }: { items: StatChip[]; className?: string }) {
  if (!items.length) return null;

  return (
    <ul className={cn("st-scroll-x -mx-4 flex gap-2 px-4 md:mx-0 md:flex-wrap md:px-0", className)}>
      {items.map((item) => {
        const body = (
          <>
            <span className="ac-num font-bold" style={{ color: "var(--ac-navy-900)" }}>
              {item.value}
            </span>{" "}
            <span style={{ color: "var(--ac-ink-2)" }}>{item.label}</span>
          </>
        );
        const shared =
          "inline-flex min-h-10 items-center gap-1.5 whitespace-nowrap rounded-full border px-4 text-[length:var(--ac-text-sm)] font-semibold";
        return (
          <li key={item.id} className="shrink-0">
            {item.href ? (
              <Link
                href={item.href}
                className={cn(shared, "transition-colors hover:border-[var(--ac-navy-500)]")}
                style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
              >
                {body}
              </Link>
            ) : (
              <span className={shared} style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}>
                {body}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
