/**
 * Tutor dashboard — the metric rail and the pay strip (designteacher.md §6).
 *
 * One sheet of label/figure cells divided by hairlines, not five cards; the
 * figures are IBM Plex Mono so they line up like a ledger. At 360px
 * it folds to two columns rather than scrolling sideways, because nothing on
 * this dashboard is allowed to scroll sideways.
 */
import type { ReactNode } from "react";
import Link from "next/link";

import { cn } from "@/lib/utils";
import { Skeleton } from "./states";

export type Metric = {
  id: string;
  /** A short, sentence-case column head. */
  label: string;
  value: ReactNode;
  /** One short qualifier under the figure. */
  hint?: ReactNode;
  href?: string;
  /** `attention` puts an orange dot beside the figure. The figure stays ink. */
  tone?: "default" | "attention";
};

function Cell({ metric, money }: { metric: Metric; money?: boolean }) {
  const body = (
    <>
      {/* ac-section / ac-num stay as hooks: the e2e specs read figures by them. */}
      <span className="ac-section block truncate" style={{ color: "var(--ac-ink-3)", fontWeight: 500 }}>
        {metric.label}
      </span>
      <span
        className="ac-num tu-fig-xl mt-1.5 flex items-center gap-2 truncate"
        style={{ color: "var(--ac-navy-900)" }}
        data-money={money ? "" : undefined}
      >
        {metric.tone === "attention" && (
          <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: "var(--tu-attention)" }} />
        )}
        {metric.value}
      </span>
      {metric.hint && (
        <span className="mt-1 block truncate text-[13px]" style={{ color: "var(--ac-ink-3)" }}>
          {metric.hint}
        </span>
      )}
    </>
  );

  // The whole cell is the target when there is somewhere to go — a tutor on a
  // phone should not have to hit a word.
  const shared = "block h-full min-w-0 px-4 py-4 md:px-5";
  return metric.href ? (
    <Link href={metric.href} className={cn(shared, "tu-row-link")}>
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
  money,
}: {
  metrics: Metric[];
  loading?: boolean;
  className?: string;
  /** Every figure is an amount: the "Hide amounts" switch blurs them. */
  money?: boolean;
}) {
  if (loading) return <Skeleton lines={1} height={96} className={className} label="Loading your numbers" />;
  if (!metrics.length) return null;

  return (
    <div
      className={cn("overflow-hidden rounded-[var(--ac-radius)] border", className)}
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)", boxShadow: "var(--tu-shadow-1)" }}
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
            <Cell metric={metric} money={money} />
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
  if (loading) return <Skeleton lines={1} height={96} className={className} label="Loading your pay" />;

  return (
    <MetricRail
      money
      className={className}
      metrics={[
        { id: "earned", label: "Earned this month", value: earned, href },
        // Ink, not orange: pending money is on its way, not something to fix.
        { id: "pending", label: "Pending", value: pending, hint: "Taught, not yet paid out", href },
        { id: "next", label: "Next payout", value: next, hint: nextDetail, href },
      ]}
    />
  );
}
