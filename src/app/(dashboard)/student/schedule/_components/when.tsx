import { formatClassTime } from "@/lib/student/timezone";

/**
 * Times on Classes, in sentence case.
 *
 * `formatClassTime` writes its day in eyebrow capitals ("TOMORROW",
 * "WED 4 MAR"), which used to be hidden under an uppercase label style. The
 * labels are sentence case now, so the capitals are turned back into words
 * here, and only the day: "PM" and the zone stay as they are.
 */

const RELATIVE = new Set(["TODAY", "TOMORROW", "YESTERDAY"]);

/** "TOMORROW" → "Tomorrow", "WED 4 MAR" → "Wed 4 Mar". */
export const dayWord = (day: string) => day.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase());

/** The day inside a sentence: "yesterday", or "Wed 4 Mar". */
export const dayInline = (day: string) => (RELATIVE.has(day) ? day.toLowerCase() : dayWord(day));

/** "Tomorrow · 4:30 PM GST". */
export function whenLabel(at: Date, zone: string, now: number): string {
  const time = formatClassTime(at, zone, now);
  return `${dayWord(time.day)} · ${time.time} ${time.zoneLabel}`;
}

/** A class's time block, stacked: the day in words, then the time at 20px and tabular, then the zone. */
export function When({ at, zone, now }: { at: Date; zone: string; now: number }) {
  const time = formatClassTime(at, zone, now);
  return (
    <span className="flex flex-col">
      <span className="text-[length:var(--ac-text-sm)] font-semibold" style={{ color: "var(--ac-ink-2)" }}>
        {dayWord(time.day)}
      </span>
      <span
        className="st-display whitespace-nowrap text-[1.25rem] font-bold leading-tight"
        style={{ color: "var(--ac-navy-900)" }}
      >
        {time.time}
      </span>
      <span className="text-[length:var(--ac-text-xs)]" style={{ color: "var(--ac-ink-3)" }}>
        {time.zoneLabel}
      </span>
    </span>
  );
}
