/**
 * IBGram Console — marks.
 *
 * Small, dumb, presentational pieces used across every console surface. Every
 * colour comes from a token in tokens.css; none of these hardcode a hex value.
 */
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export type SpineState = "idle" | "active" | "attention" | "danger" | "done";

/** The signature: a 3px left edge encoding state. Costs no horizontal space. */
export function Spine({
  state = "idle",
  className,
  children,
}: {
  state?: SpineState;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("ac-spine pl-3", className)} data-state={state}>
      {children}
    </div>
  );
}

/**
 * The 7-segment IB band. Deliberately restricted to measures where IB bands are
 * semantically real — tutor quality and student attainment. Everything else uses
 * TrackMeter; a 7-segment strip is a lossy way to show "63%".
 */
export function BandStrip({
  band,
  label,
  className,
}: {
  band: number;
  label?: string;
  className?: string;
}) {
  // NaN survived the clamp and fell through to the green branch, so a broken
  // value rendered as a good one.
  const safe = Number.isFinite(band) ? band : 0;
  const filled = Math.max(0, Math.min(7, Math.round(safe)));
  const tone =
    filled <= 2 ? "var(--ac-danger)" : filled <= 4 ? "var(--ac-orange-500)" : "var(--ac-green-600)";

  return (
    <span
      className={cn("inline-flex items-center gap-2", className)}
      role="img"
      aria-label={`${label ? `${label}: ` : ""}band ${filled} of 7`}
    >
      <span aria-hidden className="inline-flex gap-[2px]">
        {Array.from({ length: 7 }, (_, index) => (
          <span
            key={index}
            className="h-3 w-[6px] rounded-[1px]"
            style={{ background: index < filled ? tone : "var(--ac-line)" }}
          />
        ))}
      </span>
      <span className="ac-num text-[length:var(--ac-text-xs)] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
        {filled}
      </span>
    </span>
  );
}

/** A number with a 3px track under it. The default mark for any rate or percentage. */
export function TrackMeter({
  value,
  max = 100,
  tone = "info",
  className,
}: {
  value: number;
  max?: number;
  tone?: "info" | "ok" | "warn" | "danger";
  className?: string;
}) {
  const ratio = Number.isFinite(value) && Number.isFinite(max) && max > 0 ? (value / max) * 100 : 0;
  const pct = Math.max(0, Math.min(100, ratio));
  const fill = {
    info: "var(--ac-azure-500)",
    ok: "var(--ac-green-600)",
    warn: "var(--ac-orange-500)",
    danger: "var(--ac-danger)",
  }[tone];

  return (
    <span
      className={cn("block h-[3px] w-full overflow-hidden rounded-full", className)}
      style={{ background: "var(--ac-line)" }}
      role="img"
      aria-label={`${Math.round(pct)}%`}
    >
      <span className="block h-full rounded-full" style={{ width: `${pct}%`, background: fill }} />
    </span>
  );
}

export type DotTone = "idle" | "info" | "ok" | "warn" | "danger";

/**
 * Status is never colour alone — the dot always ships with its word, so the
 * meaning survives for colour-blind readers and in a screenshot.
 */
export function StatusDot({ tone = "idle", label }: { tone?: DotTone; label: string }) {
  const colour = {
    idle: "var(--ac-ink-3)",
    info: "var(--ac-azure-500)",
    ok: "var(--ac-green-600)",
    warn: "var(--ac-orange-500)",
    danger: "var(--ac-danger)",
  }[tone];

  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span aria-hidden className="size-[6px] shrink-0 rounded-full" style={{ background: colour }} />
      <span style={{ color: "var(--ac-ink-2)" }}>{label}</span>
    </span>
  );
}

/** Money always carries its symbol and always 2dp, right-aligned and tabular. */
export function Money({
  amount,
  currency = "INR",
  className,
}: {
  amount: number | string | null | undefined;
  currency?: string;
  className?: string;
}) {
  const numeric = typeof amount === "string" ? Number(amount) : amount;
  if (numeric == null || !Number.isFinite(numeric)) {
    return <span className={cn("ac-num", className)} style={{ color: "var(--ac-ink-3)" }}>—</span>;
  }
  return <span className={cn("ac-num tabular-nums", className)}>{formatMoney(numeric, currency)}</span>;
}

/**
 * Exported for tests. Intl throws RangeError on anything that is not a 3-letter
 * ISO code, and one Payment row with currency "" or "Rs" was enough to take
 * down the whole admin page.
 */
export function formatMoney(value: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    const amount = new Intl.NumberFormat("en-IN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
    return currency ? `${currency} ${amount}` : amount;
  }
}

/** An id, order number or slug. Monospace so it can be compared by eye. */
export function Ref({ value, className }: { value: string; className?: string }) {
  return (
    <code className={cn("ac-data rounded px-1 py-0.5", className)} style={{ background: "var(--ac-surface-2)", color: "var(--ac-ink-2)" }}>
      {value}
    </code>
  );
}

/** Relative by default, absolute IST in the title. */
export function Timestamp({ value, className }: { value: Date | string | number | null | undefined; className?: string }) {
  // `!value` rejected 0, so an epoch-0 timestamp rendered as "—".
  if (value === null || value === undefined || value === "") {
    return <span className={className} style={{ color: "var(--ac-ink-3)" }}>—</span>;
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return <span className={className} style={{ color: "var(--ac-ink-3)" }}>—</span>;
  }

  const absolute = new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  }).format(date);

  return (
    <time dateTime={date.toISOString()} title={`${absolute} IST`} className={cn("whitespace-nowrap", className)}>
      {formatRelative(date)}
    </time>
  );
}

/** Exported for tests — relative time with a sensible ceiling. */
export function formatRelative(date: Date, now: Date = new Date()): string {
  const seconds = Math.round((now.getTime() - date.getTime()) / 1000);
  const future = seconds < 0;
  const abs = Math.abs(seconds);

  const unit =
    abs < 60 ? `${abs}s` :
    abs < 3600 ? `${Math.floor(abs / 60)}m` :
    abs < 86_400 ? `${Math.floor(abs / 3600)}h` :
    abs < 2_592_000 ? `${Math.floor(abs / 86_400)}d` :
    abs < 31_536_000 ? `${Math.min(11, Math.floor(abs / 2_592_000))}mo` :
    `${Math.floor(abs / 31_536_000)}y`;

  if (abs < 45) return future ? "in a moment" : "just now";
  return future ? `in ${unit}` : `${unit} ago`;
}

/** A change beside a figure. Never shown on its own. */
export function Delta({ value, invert = false }: { value: number; invert?: boolean }) {
  if (!value) return null;
  const good = invert ? value < 0 : value > 0;
  return (
    <span
      className="ac-num ml-1.5 text-[length:var(--ac-text-xs)] font-semibold"
      style={{ color: good ? "var(--ac-ok)" : "var(--ac-danger)" }}
    >
      {value > 0 ? "▲" : "▼"}
      {Math.abs(value)}
    </span>
  );
}

/** One hairline stroke. No axes, no fill, no colour. */
export function Sparkline({ points, className }: { points: number[]; className?: string }) {
  if (points.length < 2) return null;
  const max = Math.max(...points);
  const min = Math.min(...points);
  const span = max - min || 1;
  const path = points
    .map((point, index) => {
      const x = (index / (points.length - 1)) * 100;
      const y = 20 - ((point - min) / span) * 18 - 1;
      return `${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");

  return (
    <svg
      viewBox="0 0 100 20"
      preserveAspectRatio="none"
      className={cn("h-5 w-full", className)}
      aria-hidden
      focusable="false"
    >
      <path d={path} fill="none" stroke="var(--ac-ink-3)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** A person, with initials when there is no photo. */
export function PersonChip({
  name,
  detail,
  photoUrl,
}: {
  name: string;
  detail?: string;
  photoUrl?: string | null;
}) {
  const initials = (name ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      {photoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={photoUrl} alt="" className="size-6 shrink-0 rounded-full object-cover" />
      ) : (
        <span
          aria-hidden
          className="grid size-6 shrink-0 place-items-center rounded-full text-[10px] font-semibold"
          style={{ background: "var(--ac-navy-50)", color: "var(--ac-navy-700)" }}
        >
          {initials || "?"}
        </span>
      )}
      <span className="min-w-0">
        <span className="block truncate font-medium">{name || "Unknown"}</span>
        {detail && (
          <span className="block truncate text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
            {detail}
          </span>
        )}
      </span>
    </span>
  );
}
