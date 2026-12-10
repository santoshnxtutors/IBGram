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

/* -------------------------------------------------------------------------- */
/* Custom windows and year-over-year                                          */
/* -------------------------------------------------------------------------- */

/** Search Analytics keeps sixteen months, counted back from today. */
export const GSC_HISTORY_MONTHS = 16;

/** What a window is compared against: the equal stretch before it, or the same dates a year earlier. */
export type Comparison = "previous" | "year";

/**
 * `date` moved back by whole calendar months, landing on the month's last day
 * when the day does not exist there — 31 Mar minus one month is 28 Feb, and
 * 29 Feb minus a year is 28 Feb. `setUTCMonth` would roll both into March.
 */
export function monthsBefore(date: Date, months: number): Date {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() - months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay)));
}

/** The first and last day Search Console can answer for: 16 months back, to three days ago. */
export function dataBounds(now: Date = new Date()): DateRange {
  return {
    startDate: isoDay(monthsBefore(now, GSC_HISTORY_MONTHS)),
    endDate: isoDay(shift(now, GSC_DATA_LAG_DAYS)),
  };
}

/** The same calendar dates one year earlier. */
export function yearAgoWindow(range: DateRange): DateRange {
  const back = (day: string) => isoDay(monthsBefore(new Date(`${day}T00:00:00Z`), 12));
  return { startDate: back(range.startDate), endDate: back(range.endDate) };
}

export function comparisonWindow(range: DateRange, comparison: Comparison): DateRange {
  return comparison === "year" ? yearAgoWindow(range) : previousWindow(range);
}

/** A real calendar day in YYYY-MM-DD, or null. Rejects 2026-02-30, which `Date` would roll into March. */
function parseDay(raw: string | undefined): string | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const date = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && isoDay(date) === raw ? raw : null;
}

export type CustomWindow = { ok: true; range: DateRange; note: string | null } | { ok: false; error: string };

/**
 * `?from=&to=` checked against what Search Console can actually return.
 *
 * Dates past the last settled day or before the 16-month horizon are pulled
 * in, with a sentence saying so — asking for "1 Jan to today" should show
 * 1 Jan to three days ago, not refuse. A window lying wholly outside the data,
 * or one that runs backwards, is refused instead, because there is nothing
 * sensible to pull it in to.
 */
export function customWindow(from: string | undefined, to: string | undefined, now: Date = new Date()): CustomWindow {
  const start = parseDay(from);
  const end = parseDay(to);
  if (!start || !end) return { ok: false, error: "A custom range needs both a start and an end date." };
  if (start > end) return { ok: false, error: "The start date is after the end date." };

  const bounds = dataBounds(now);
  if (start > bounds.endDate) {
    return {
      ok: false,
      error: `Search Console runs about ${GSC_DATA_LAG_DAYS} days behind; the last settled day is ${bounds.endDate}.`,
    };
  }
  if (end < bounds.startDate) {
    return {
      ok: false,
      error: `Search Console keeps ${GSC_HISTORY_MONTHS} months of data; nothing before ${bounds.startDate} can be read.`,
    };
  }

  const notes: string[] = [];
  const range = { startDate: start, endDate: end };
  if (end > bounds.endDate) {
    range.endDate = bounds.endDate;
    notes.push(`ends on ${bounds.endDate}, the last settled day`);
  }
  if (start < bounds.startDate) {
    range.startDate = bounds.startDate;
    notes.push(`starts on ${bounds.startDate}, the furthest back Search Console keeps`);
  }
  return { ok: true, range, note: notes.length ? `The window ${notes.join(" and ")}.` : null };
}

export type RangeSelection = {
  range: DateRange;
  previous: DateRange;
  comparison: Comparison;
  /** The preset in force, or null when the URL named its own dates. */
  days: RangeDays | null;
  /** The query-string pairs that reproduce this window, for every other link on the board. */
  params: Record<string, string>;
  /** Why the URL's custom dates were adjusted or refused. */
  note: string | null;
  /** Set when the comparison window reaches past the 16 months Search Console keeps. */
  comparisonNote: string | null;
  /** The selectable days, for the date inputs' min and max. */
  bounds: DateRange;
};

/**
 * The window a board shows, from its URL: `?range=7|28|90`, or `?from=&to=`
 * for custom dates (which win when both are valid), and `?compare=year` for
 * year-over-year instead of the previous period.
 */
export function parseRangeSelection(
  query: Record<string, string | string[] | undefined>,
  options: { now?: Date; fallbackDays?: RangeDays } = {},
): RangeSelection {
  const now = options.now ?? new Date();
  const read = (key: string) => {
    const value = query[key];
    return (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
  };
  const comparison: Comparison = read("compare") === "year" ? "year" : "previous";
  const bounds = dataBounds(now);

  let range: DateRange;
  let days: RangeDays | null = null;
  let params: Record<string, string>;
  let note: string | null = null;

  const from = read("from");
  const to = read("to");
  const custom = from || to ? customWindow(from, to, now) : null;
  if (custom?.ok) {
    range = custom.range;
    note = custom.note;
    params = { from: range.startDate, to: range.endDate };
  } else {
    if (custom) note = `${custom.error} Showing the default window instead.`;
    const raw = read("range");
    days = raw ? parseRangeDays(raw) : (options.fallbackDays ?? DEFAULT_RANGE_DAYS);
    range = recentWindow(days, now);
    params = { range: String(days) };
  }
  if (comparison === "year") params.compare = "year";

  const previous = comparisonWindow(range, comparison);
  return {
    range,
    previous,
    comparison,
    days,
    params,
    note,
    comparisonNote:
      previous.startDate < bounds.startDate
        ? `The comparison window starts before the ${GSC_HISTORY_MONTHS} months Search Console keeps, so its figures are partial or empty.`
        : null,
    bounds,
  };
}

/** "the 28 days before it (…)" or "the same dates a year earlier (…)". */
export function describeComparison(selection: Pick<RangeSelection, "range" | "previous" | "comparison">): string {
  const span = describeRange(selection.previous);
  return selection.comparison === "year"
    ? `the same dates a year earlier (${span})`
    : `the ${dayCount(selection.range)} days before it (${span})`;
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
