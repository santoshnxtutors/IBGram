/**
 * IBGram Console — layout pieces.
 *
 * MetricRail replaces the stat-tile grid: one hairline-separated row, a quarter
 * of the height, no boxes. WorkColumn replaces the card grid below it: one
 * vertical list, one action per row.
 */
import type { ReactNode } from "react";
import Link from "next/link";

import { cn } from "@/lib/utils";
import { Delta, Sparkline, Spine, type SpineState } from "./marks";

export function PageTitle({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
      <div className="min-w-0">
        <h1 className="ac-title">{title}</h1>
        {description && (
          <p className="mt-1.5 max-w-3xl text-[length:var(--ac-text-base)] leading-6" style={{ color: "var(--ac-ink-2)" }}>
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Section({
  label,
  actions,
  children,
  className,
}: {
  label?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("mb-6", className)}>
      {(label || actions) && (
        <div className="mb-2 flex items-center justify-between gap-3">
          {label && <h2 className="ac-section">{label}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

/** A plain surface. Elevation is a hairline, never a shadow. */
export function Panel({ children, className, padded = true }: { children: ReactNode; className?: string; padded?: boolean }) {
  return (
    <div
      className={cn("rounded-[var(--ac-radius)] border", padded && "p-4", className)}
      style={{ background: "var(--ac-surface)", borderColor: "var(--ac-line)" }}
    >
      {children}
    </div>
  );
}

export type Metric = {
  label: string;
  value: string | number;
  delta?: number;
  invertDelta?: boolean;
  trend?: number[];
  href?: string;
  active?: boolean;
};

/**
 * One row, hairline-separated. Replaces the four-stat-tile grid: same facts,
 * a quarter of the height, and it does not push the work below the fold.
 */
export function MetricRail({ metrics, className }: { metrics: Metric[]; className?: string }) {
  if (!metrics.length) return null;

  return (
    <div
      className={cn("mb-6 grid gap-px overflow-hidden rounded-[var(--ac-radius)] border", className)}
      style={{
        borderColor: "var(--ac-line)",
        background: "var(--ac-line)",
        gridTemplateColumns: `repeat(auto-fit, minmax(150px, 1fr))`,
      }}
    >
      {metrics.map((metric, metricIndex) => {
        const body = (
          <>
            <p className="ac-section truncate">{metric.label}</p>
            <p className="ac-num mt-1 text-[length:var(--ac-text-metric)] font-semibold leading-tight" style={{ color: "var(--ac-ink)" }}>
              {metric.value}
              {metric.delta != null && <Delta value={metric.delta} invert={metric.invertDelta} />}
            </p>
            {metric.trend && metric.trend.length > 1 && <Sparkline points={metric.trend} className="mt-1.5" />}
          </>
        );

        if (!metric.href) {
          return (
            <div key={`${metric.label}-${metricIndex}`} className="px-4 py-3" style={{ background: "var(--ac-surface)" }}>
              {body}
            </div>
          );
        }

        return (
          <Link
            key={`${metric.label}-${metricIndex}`}
            href={metric.href}
            className="px-4 py-3 transition-colors"
            style={{ background: metric.active ? "var(--ac-azure-50)" : "var(--ac-surface)" }}
          >
            {body}
          </Link>
        );
      })}
    </div>
  );
}

export type WorkItem = {
  id: string;
  state?: SpineState;
  lead?: string;
  title: string;
  detail?: string;
  actionLabel?: string;
  actionHref?: string;
};

/**
 * The work column: one vertical list, priority ordered, one action per row.
 * An empty column is a success state, not a blank panel.
 */
export function WorkColumn({
  items,
  emptyTitle = "Nothing needs you",
  emptyDetail,
}: {
  items: WorkItem[];
  emptyTitle?: string;
  emptyDetail?: string;
}) {
  if (!items.length) {
    return (
      <Panel className="text-center">
        <p className="text-[length:var(--ac-text-base)] font-medium" style={{ color: "var(--ac-ink)" }}>
          {emptyTitle}
        </p>
        {emptyDetail && (
          <p className="mt-1 text-[length:var(--ac-text-sm)]" style={{ color: "var(--ac-ink-2)" }}>
            {emptyDetail}
          </p>
        )}
      </Panel>
    );
  }

  return (
    <ul
      className="overflow-hidden rounded-[var(--ac-radius)] border"
      style={{ borderColor: "var(--ac-line)", background: "var(--ac-surface)" }}
    >
      {items.map((item) => (
        <li key={item.id} style={{ borderColor: "var(--ac-line)" }} className="border-t first:border-t-0">
          <Spine state={item.state ?? "idle"} className="flex items-center gap-3 py-2.5 pr-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-[length:var(--ac-text-base)]" style={{ color: "var(--ac-ink)" }}>
                {item.lead && (
                  <span className="ac-num mr-2 font-semibold" style={{ color: "var(--ac-ink-3)" }}>
                    {item.lead}
                  </span>
                )}
                {item.title}
              </p>
              {item.detail && (
                <p className="mt-0.5 truncate text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
                  {item.detail}
                </p>
              )}
            </div>
            {item.actionLabel && item.actionHref && (
              <Link
                href={item.actionHref}
                className="shrink-0 rounded-[var(--ac-radius-sm)] border px-3 py-1.5 text-[length:var(--ac-text-xs)] font-semibold transition-colors"
                style={{ borderColor: "var(--ac-line-strong)", color: "var(--ac-navy-500)", background: "var(--ac-surface)" }}
              >
                {item.actionLabel}
              </Link>
            )}
          </Spine>
        </li>
      ))}
    </ul>
  );
}
