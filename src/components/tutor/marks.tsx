/**
 * Tutor dashboard — marks.
 *
 * teacherplan.md §6 lists the marks as "shared with the student dashboard".
 * They already exist, fully tested, as the console's marks; this file is the
 * seam, not a second copy. Import marks from `@/components/tutor` and never
 * from the console path directly — when the marks move out of `app/admin/_ui`
 * into a neutral folder, this one line changes and nothing else does.
 */
export {
  Spine,
  BandStrip,
  TrackMeter,
  StatusDot,
  Money,
  Ref,
  Timestamp,
  Delta,
  Sparkline,
  PersonChip,
  formatMoney,
  formatRelative,
} from "@/app/admin/_ui/marks";
export type { SpineState, DotTone } from "@/app/admin/_ui/marks";

import { formatRelative } from "@/app/admin/_ui/marks";

/**
 * "in 19m" beside a class that has not started.
 *
 * `now` is required, not defaulted: reading the clock during render is impure,
 * and a defaulted `Date.now()` gives every row on a column a slightly
 * different idea of the time. The surface that owns the clock passes it down,
 * so one interval drives everything and a test can set the time.
 */
export function Countdown({
  to,
  now,
  className,
}: {
  to: Date | string | number;
  now: number;
  className?: string;
}) {
  const at = to instanceof Date ? to : new Date(to);
  if (Number.isNaN(at.getTime())) return null;
  return (
    <span className={className} style={{ color: "var(--ac-ink-3)" }}>
      {formatRelative(at, new Date(now))}
    </span>
  );
}

/**
 * A rating as five stars: the house twin of the retired `Stars`, which stays
 * in `dashboard/ui` because the public review form still renders it, so
 * restyling that one would silently restyle a marketing page.
 *
 * Orange is a FILL here, the one use the fill-only rule allows it; the number
 * itself travels in the label, never in the colour.
 */
export function Rating({ value }: { value: number }) {
  // A NaN fails every comparison and would draw five empty stars, which reads
  // as a zero — and a zero is a score. A broken value says so in words.
  if (!Number.isFinite(value)) return <span style={{ color: "var(--ac-ink-3)" }}>Not rated</span>;

  const filled = Math.round(value);
  return (
    <span role="img" aria-label={`${value} out of 5`} className="inline-flex items-center gap-0.5">
      {[1, 2, 3, 4, 5].map((star) => (
        <svg
          key={star}
          aria-hidden
          viewBox="0 0 20 20"
          className="size-3.5"
          style={{ fill: star <= filled ? "var(--ac-orange-500)" : "var(--ac-line-strong)" }}
        >
          <path d="M10 1.5l2.6 5.3 5.9.85-4.25 4.15 1 5.85L10 14.9l-5.25 2.75 1-5.85L1.5 7.65l5.9-.85z" />
        </svg>
      ))}
    </span>
  );
}
