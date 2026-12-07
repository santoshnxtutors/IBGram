/**
 * A booked demo as an .ics file, for whatever calendar the family keeps.
 *
 * A file rather than a Google invite: `createDemoMeeting` attaches a Meet to
 * every event it creates, and a Meet button on a class that runs in the Studio
 * is a second room — the tutor waits in one while the family sits in the other.
 *
 * Neither directive, so the sheet builds it in the browser and a test reads it
 * without one.
 */

/** `20261204T113000Z`. UTC with the Z, so no calendar app guesses a zone. */
const utc = (at: Date) => at.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/**
 * RFC 5545 §3.3.11: backslash, semicolon, comma and newline are escaped in a
 * TEXT value. A bare comma in "Maths AA, HL" splits the title in some clients,
 * and a bare newline ends the property, so the rest is read as a new one.
 */
const text = (value: string) =>
  value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

export function demoInvite(input: {
  /** The class id. Stable, so downloading twice updates one entry, not two. */
  uid: string;
  title: string;
  startsAt: Date;
  minutes: number;
  /** The classroom, absolute: a calendar has no page to resolve a path against. */
  url: string;
  now: Date;
}): string {
  const endsAt = new Date(input.startsAt.getTime() + input.minutes * 60_000);

  // CRLF, which the RFC requires and Outlook enforces.
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//IB Gram//Demo//EN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${input.uid}@ibgram.com`,
    `DTSTAMP:${utc(input.now)}`,
    `DTSTART:${utc(input.startsAt)}`,
    `DTEND:${utc(endsAt)}`,
    `SUMMARY:${text(input.title)}`,
    `DESCRIPTION:${text(`Join in the IB Gram classroom: ${input.url}`)}`,
    `LOCATION:${text(input.url)}`,
    `URL:${input.url}`,
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}
