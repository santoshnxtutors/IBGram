/**
 * Tutor dashboard — the metric rail and the pay strip (teacherplan.md §4.4).
 *
 * One band of label/value cells divided by hairlines, not five cards. At 360px
 * it folds to two columns rather than scrolling sideways, because nothing on
 * this dashboard is allowed to scroll sideways.
 */
import type { ReactNode } from "react";
import Link from "next/link";

import { cn } from "@/lib/utils";
import { Skeleton } from "./states";

export type Metric = {
  id: string;
  /** 11px uppercase. Two words at most — this is a column head, not a sentence. */
  label: string;
  value: ReactNode;
  /** One short qualifier under the figure. */
  hint?: ReactNode;
  href?: string;
  /** `attention` tints the figure with the text-safe orange. Never colour alone. */
  tone?: "default" | "attention";
};

function Cell({ metric }: { metric: Metric }) {
  const body = (
    <>
      <span className="ac-section block truncate">{metric.label}</span>
      <span
        className="ac-num mt-1 block text-[length:var(--ac-text-metric)] font-semibold leading-tight"
        style={{ color: metric.tone === "attention" ? "var(--ac-warn)" : "var(--ac-ink)" }}
      >
        {metric.value}
      </span>
      {metric.hint && (
        <span className="mt-0.5 block truncate text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
          {metric.hint}
        </span>
      )}
    </>
  );

  // The whole cell is the target when there is somewhere to go — a tutor on a
  // phone should not have to hit a word.
  const shared = "block min-w-0 px-4 py-3.5";
  return metric.href ? (
    <Link href={metric.href} className={cn(shared, "transition-colors hover:bg-[var(--ac-surface-2)]")}>
      {body}
    </Link>
  ) : (
    <div className={shared}>{body}</div>
  );
}

/** The rail. `columns` only sets the widest breakpoint; narrow is always two up. */
export function MetricRail({
  metrics,
  loading,
  className,
}: {
  metrics: Metric[];
  loading?: boolean;
  className?: string;
}) {
  if (loading) return <Skeleton lines={1} height={78} className={className} label="Loading your numbers" />;
  if (!metrics.length) return null;

  return (
    <div
      className={cn("overflow-hidden rounded-[var(--ac-radius)] border", className)}
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      {/* Hairlines on the top and left of each cell, with the grid pulled 1px
          up and left so the outer ones vanish under the container's own
          border. Unlike a gap-px grid this leaves no coloured block when the
          last row is short, and unlike :last-child borders it is correct at
          every breakpoint without counting cells. */}
      <div
        className={cn(
          "-ml-px -mt-px grid grid-cols-2",
          metrics.length >= 5 ? "sm:grid-cols-3 lg:grid-cols-5" : metrics.length === 4 ? "lg:grid-cols-4" : "sm:grid-cols-3",
        )}
      >
        {metrics.map((metric) => (
          <div key={metric.id} className="min-w-0 border-l border-t" style={{ borderColor: "var(--ac-line)" }}>
            <Cell metric={metric} />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The pay strip. Sits directly under the rail because money is the second
 * question every tutor has, and no click should be needed to answer it.
 *
 * Values are `ReactNode`, not numbers: payout amounts arrive as fixed-scale
 * strings from the server and must be rendered, never re-parsed.
 */
export function PayStrip({
  earned,
  pending,
  next,
  nextDetail,
  loading,
  href = "/tutor/earnings",
  className,
}: {
  earned: ReactNode;
  pending: ReactNode;
  next: ReactNode;
  nextDetail?: ReactNode;
  loading?: boolean;
  href?: string;
  className?: string;
}) {
  if (loading) return <Skeleton lines={1} height={78} className={className} label="Loading your pay" />;

  return (
    <MetricRail
      className={className}
      metrics={[
        { id: "earned", label: "Earned this month", value: earned, href },
        { id: "pending", label: "Pending", value: pending, href, tone: "attention" },
        { id: "next", label: "Next payout", value: next, hint: nextDetail, href },
      ]}
    />
  );
}
