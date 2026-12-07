import type { StudentClass } from "@/lib/student/classes-loader";
import { addLocalDays, localParts, startOfLocalWeek } from "@/lib/student/timezone";

/**
 * The §S2 month calendar, as data.
 *
 * Pure, so the one property that matters can be checked without a browser:
 * a class sits on the date it starts on **in the viewer's zone**, through
 * `localParts`, never on its UTC date. A 23:00 class in Dubai is the next
 * morning in Delhi, and a calendar that puts it on one date for both is wrong
 * for one of them — usually the overseas family, who are the reason §S2 asks
 * for this to be timezone-correct at all.
 *
 * Weeks start on Monday, like the attendance grid further down the same page.
 * The tutor's month grid starts on Sunday; two grids on one student page that
 * disagreed about where a week begins would be one too many, so this does
 * not borrow that one.
 */

export type MonthDay = {
  /** `2026-03-05`. */
  isoDate: string;
  /** False for the neighbouring months' days that pad the first and last week. */
  inMonth: boolean;
  /** That day's classes, earliest first. */
  classes: StudentClass[];
};

/** `2026-03` moved by whole months, staying a calendar month. */
export function shiftMonth(month: string, by: number): string {
  const [year, index] = month.split("-").map(Number);
  return new Date(Date.UTC(year!, index! - 1 + by, 1)).toISOString().slice(0, 7);
}

/**
 * `March 2026`, and `Thursday 5 March` — formatted in UTC because the input is
 * already a calendar date. Formatting it in the viewer's zone would move a
 * date west of UTC back a day.
 */
export const monthLabel = (month: string): string =>
  new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${month}-01T00:00:00.000Z`),
  );

export const longDate = (isoDate: string): string =>
  new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${isoDate}T00:00:00.000Z`));

/** Whole Monday-to-Sunday weeks covering `month`, with each day's classes in `zone`. */
export function monthGrid(
  classes: readonly StudentClass[],
  month: string,
  zone: string,
): MonthDay[][] {
  const byDay = new Map<string, StudentClass[]>();
  for (const row of classes) {
    const key = localParts(row.scheduledAt, zone).isoDate;
    const held = byDay.get(key);
    if (held) held.push(row);
    else byDay.set(key, [row]);
  }
  for (const held of byDay.values()) {
    held.sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
  }

  const last = addLocalDays(`${shiftMonth(month, 1)}-01`, -1);
  // The 1st is a calendar date held as a UTC midnight, so "UTC" here is day
  // arithmetic, not anybody's zone.
  let monday = startOfLocalWeek(new Date(`${month}-01T00:00:00.000Z`), "UTC");

  const weeks: MonthDay[][] = [];
  // ISO dates compare correctly as strings, which is why they are strings.
  while (monday <= last) {
    const week: MonthDay[] = [];
    for (let day = 0; day < 7; day += 1) {
      const isoDate = addLocalDays(monday, day);
      week.push({ isoDate, inMonth: isoDate.startsWith(month), classes: byDay.get(isoDate) ?? [] });
    }
    weeks.push(week);
    monday = addLocalDays(monday, 7);
  }
  return weeks;
}
