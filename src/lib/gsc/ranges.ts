/**
 * Date windows for Search Console. Pure — no I/O, no clock of its own.
 *
 * Search Console finalises a day's data roughly three days late. Every script
 * under `scripts/gsc/` already compensates by hand (`day(31)` to `day(4)`,
 * `day(90)` to `day(3)`, `Date.now() - 3 * 86400000`), each with a slightly
 * different number. Those three different lags are why a figure on one board
 * never matched the same figure on another. One constant here, used by all of
 * them, is the point.
 */

/** Days of lag before Search Console data is worth reading. */
export const GSC_DATA_LAG_DAYS = 3;

export type DateRange = { startDate: string; endDate: string };

/** The windows the boards offer. 28 is the Search Console default. */
export const RANGE_PRESETS = [7, 28, 90] as const;
export type RangeDays = (typeof RANGE_PRESETS)[number];

export const DEFAULT_RANGE_DAYS: RangeDays = 28;

/** `?range=7` from a URL, or the default when it is absent or nonsense. */
export function parseRangeDays(raw: string | string[] | undefined): RangeDays {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const days = Number(value);
  return (RANGE_PRESETS as readonly number[]).includes(days)
    ? (days as RangeDays)
    : DEFAULT_RANGE_DAYS;
}

/** UTC calendar day, which is the only form the API accepts. */
export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function shift(from: Date, days: number): Date {
  const next = new Date(from.getTime());
  next.setUTCDate(next.getUTCDate() - days);
  return next;
}

/**
 * The most recent `days` of settled data.
 *
 * Inclusive of both ends, so a 7-day window is 7 calendar days and not 8 —
 * `queries.mjs` asked for `day(31)` to `day(4)` and called it 28 days, which
 * is 28 exactly only because of the off-by-one in the other direction.
 */
export function recentWindow(days: number, now: Date = new Date()): DateRange {
  const endDate = shift(now, GSC_DATA_LAG_DAYS);
  const startDate = shift(endDate, Math.max(1, Math.floor(days)) - 1);
  return { startDate: isoDay(startDate), endDate: isoDay(endDate) };
}

/** Whole days covered by a range, both ends inclusive. */
export function dayCount(range: DateRange): number {
  const start = Date.parse(`${range.startDate}T00:00:00Z`);
  const end = Date.parse(`${range.endDate}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return 0;
  return Math.floor((end - start) / 86_400_000) + 1;
}

/**
 * The equal-length window immediately before `range`, for "vs previous period".
 *
 * Abutting rather than overlapping: a 28-day window compared against a window
 * that shares a day with it double-counts that day's clicks in the delta, and
 * the delta is the whole reason anyone looks at the comparison.
 */
export function previousWindow(range: DateRange): DateRange {
  const length = dayCount(range);
  const end = shift(new Date(`${range.startDate}T00:00:00Z`), 1);
  const start = shift(end, Math.max(1, length) - 1);
  return { startDate: isoDay(start), endDate: isoDay(end) };
}

/** "1 Oct – 28 Oct 2026", for a board heading. */
export function describeRange(range: DateRange): string {
  const fmt = (day: string, withYear: boolean) => {
    const date = new Date(`${day}T00:00:00Z`);
    if (Number.isNaN(date.getTime())) return day;
    return date.toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      year: withYear ? "numeric" : undefined,
      timeZone: "UTC",
    });
  };
  const sameYear = range.startDate.slice(0, 4) === range.endDate.slice(0, 4);
  return `${fmt(range.startDate, !sameYear)} – ${fmt(range.endDate, true)}`;
}
