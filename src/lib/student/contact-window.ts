/**
 * When a family has said we may phone them — studentplan.md §S6's contact
 * window, "don't call before 4pm".
 *
 * Pure: no Prisma, no `server-only`, no clock of its own. The student's save
 * action validates with it and the ops console reads it beside a phone number,
 * so the two cannot disagree about what a stored window means.
 *
 * The times mean nothing without their zone. "16:00" read by an operator in
 * India is 4pm IST, which for a family in Dubai is 2:30pm — the exact call they
 * asked not to get. So the zone is stored with the times, a CHECK holds all
 * three together, and every answer here is worked out in the FAMILY's zone.
 */

import { inZone, isValidTimeZone } from "@/lib/sessions/timezone";
import { zoneAbbreviation } from "@/lib/student/timezone";

/** The database CHECK's own pattern. Zero-padded 24-hour time is what lets a
 *  plain string comparison below stand in for a time comparison. */
const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/** The zones this business teaches across, as in the tutor availability
 *  editor. The form adds the stored zone and the browser's own, so a family
 *  anywhere else is never forced into one of these. */
export const CONTACT_ZONES: readonly string[] = [
  "Asia/Kolkata",
  "Asia/Dubai",
  "Asia/Riyadh",
  "Asia/Qatar",
  "Asia/Kuwait",
  "Asia/Muscat",
  "Asia/Bahrain",
  "Asia/Singapore",
  "Europe/London",
  "America/New_York",
];

export type ContactWindow = { from: string; until: string; timeZone: string };

export type ContactWindowError = "incomplete" | "bad-time" | "ends-before-start" | "bad-zone";

/**
 * What a submitted form means, checked the way the database will check it.
 *
 * The CHECK constraint refuses the same things, but its refusal reaches a
 * student as a raw Postgres error, so every rule it holds is tested here first.
 * Both times empty is "no window": the zone select always carries a value, and
 * a zone on its own constrains nothing.
 */
export function parseContactWindow(input: {
  from?: unknown;
  until?: unknown;
  timeZone?: unknown;
}): { ok: true; window: ContactWindow | null } | { ok: false; error: ContactWindowError } {
  const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
  const from = text(input.from);
  const until = text(input.until);
  const timeZone = text(input.timeZone);

  if (!from && !until) return { ok: true, window: null };
  if (!from || !until) return { ok: false, error: "incomplete" };
  if (!TIME.test(from) || !TIME.test(until)) return { ok: false, error: "bad-time" };
  // Same-day windows only, as the CHECK has it. "22:00 to 06:00" would read as
  // empty to the console, and a family that asked for it would be phoned all day.
  if (from >= until) return { ok: false, error: "ends-before-start" };
  if (!isValidTimeZone(timeZone)) return { ok: false, error: "bad-zone" };
  return { ok: true, window: { from, until, timeZone } };
}

/** What ops read beside the phone number. */
export type CallAdvice = {
  /** Inside the window right now, in the family's zone. */
  open: boolean;
  /** One line, naming the family's zone and their local time. */
  sentence: string;
};

/**
 * Whether now is a time this family agreed to be called, in their own zone.
 *
 * `null` when they never set a window. A window that cannot be read — a zone
 * this runtime does not know, a time the CHECK should have refused — is NOT
 * open: unknown is a reason to message first, never permission to call.
 *
 * The end is exclusive, like every other window in this codebase: "16:00 to
 * 20:00" is over at 20:00.
 */
export function contactWindowNow(
  row: { contactFrom?: string | null; contactUntil?: string | null; contactTimezone?: string | null } | null | undefined,
  now: Date,
): CallAdvice | null {
  const from = row?.contactFrom ?? null;
  const until = row?.contactUntil ?? null;
  const zone = row?.contactTimezone ?? null;
  if (!from && !until && !zone) return null;

  if (!from || !until || !zone || !TIME.test(from) || !TIME.test(until) || from >= until || !isValidTimeZone(zone)) {
    return { open: false, sentence: "They set a calling window we cannot read. Message them before you call." };
  }

  const local = inZone(now, zone).time;
  const open = local >= from && local < until;
  return {
    open,
    sentence: `Call between ${from} and ${until} ${zoneAbbreviation(now, zone)} (${zone}). It is ${local} there now, ${
      open ? "inside" : "outside"
    } their window.`,
  };
}
