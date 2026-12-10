import { describe, expect, it } from "vitest";

import { demoInvite } from "../demo-calendar";

/**
 * The calendar file a family downloads after booking.
 *
 * Three ways it goes wrong without anybody noticing until the class:
 *
 *   1. **A floating time.** Without the trailing Z a calendar reads the time in
 *      whatever zone the phone is in — a Dubai family's 15:30 becomes 15:30 in
 *      Dubai, an hour and a half away from the lesson.
 *   2. **Unescaped text.** A comma splits a title in some clients, and a
 *      newline ends the property, so the rest of the line parses as a new one.
 *   3. **The wrong room.** The location is the classroom, never a Meet.
 */

const invite = (title = "Free demo: IB Maths AA HL with Priya Menon") =>
  demoInvite({
    uid: "s-1",
    title,
    startsAt: new Date("2026-12-03T10:00:00.000Z"),
    minutes: 60,
    url: "https://www.ibgram.com/studio/s-1/",
    now: new Date("2026-12-01T08:00:00.000Z"),
  });

describe("demoInvite", () => {
  it("states both ends of the class as UTC instants", () => {
    // Point 1.
    expect(invite()).toContain("\r\nDTSTART:20261203T100000Z\r\n");
    expect(invite()).toContain("\r\nDTEND:20261203T110000Z\r\n");
  });

  it("escapes what a person typed into the title", () => {
    // Point 2. The subject is free text from the booking form.
    expect(invite("Maths, AA; HL\nline two")).toContain("SUMMARY:Maths\\, AA\\; HL\\nline two\r\n");
  });

  it("points at the classroom, with one stable id per class", () => {
    // Point 3. The id is the class, so downloading twice updates one entry.
    const file = invite();
    expect(file).toContain("\r\nLOCATION:https://www.ibgram.com/studio/s-1/\r\n");
    expect(file).toContain("\r\nUID:s-1@ibgram.com\r\n");
    // CRLF everywhere: the RFC requires it and Outlook enforces it.
    expect(file.replace(/\r\n/g, "")).not.toContain("\n");
  });
});
