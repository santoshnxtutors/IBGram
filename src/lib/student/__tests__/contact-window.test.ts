import { describe, expect, it } from "vitest";

import { contactWindowNow, parseContactWindow } from "@/lib/student/contact-window";

/**
 * §S6's contact window: "don't call before 4pm". Ops phone these families, and
 * the window is only a promise if two things hold:
 *
 *   1. **The save refuses what the database would refuse**, in a sentence. The
 *      CHECK constraint holds all three columns together and rejects a window
 *      that ends before it starts; a student who trips it must read why, not a
 *      raw Postgres error.
 *   2. **"Now" is the family's now.** The console is staffed in India and the
 *      families are often in the Gulf. A 16:00 window read in IST tells an
 *      operator they may call a Dubai family at 2:30pm — the call they asked
 *      not to get.
 */

/** 2026-03-15 10:00 UTC — 15:30 in Kolkata, 14:00 in Dubai. */
const NOW = new Date(Date.UTC(2026, 2, 15, 10, 0));

describe("parseContactWindow", () => {
  it("accepts a same-day window with a zone the runtime knows", () => {
    expect(parseContactWindow({ from: "16:00", until: "20:00", timeZone: "Asia/Dubai" })).toEqual({
      ok: true,
      window: { from: "16:00", until: "20:00", timeZone: "Asia/Dubai" },
    });
  });

  it("reads two empty times as no window, whatever the zone select says", () => {
    // The select always carries a value, so "the student cleared both times"
    // arrives WITH a zone. A zone on its own constrains nothing.
    expect(parseContactWindow({ from: "", until: " ", timeZone: "Asia/Dubai" })).toEqual({ ok: true, window: null });
  });

  it("refuses half a window, because the CHECK holds the columns together", () => {
    expect(parseContactWindow({ from: "16:00", until: "", timeZone: "Asia/Dubai" })).toEqual({
      ok: false,
      error: "incomplete",
    });
  });

  it("refuses a window that ends before it starts, or as it starts", () => {
    // "22:00 to 06:00" would be an empty window to the console, so the family
    // who asked for quiet nights would read as callable all day.
    expect(parseContactWindow({ from: "22:00", until: "06:00", timeZone: "Asia/Dubai" })).toEqual({
      ok: false,
      error: "ends-before-start",
    });
    expect(parseContactWindow({ from: "16:00", until: "16:00", timeZone: "Asia/Dubai" })).toMatchObject({
      ok: false,
    });
  });

  it("refuses times the database pattern would refuse", () => {
    // Unpadded "9:00" sorts after "16:00" as a string, which is exactly the
    // comparison the console relies on. "24:00" is not a time.
    for (const from of ["9:00", "24:00", "16:00:00", "4pm"]) {
      expect(parseContactWindow({ from, until: "23:00", timeZone: "Asia/Dubai" })).toEqual({
        ok: false,
        error: "bad-time",
      });
    }
  });

  it("refuses a zone the runtime does not know, and a missing one", () => {
    expect(parseContactWindow({ from: "16:00", until: "20:00", timeZone: "Mars/Olympus_Mons" })).toEqual({
      ok: false,
      error: "bad-zone",
    });
    expect(parseContactWindow({ from: "16:00", until: "20:00", timeZone: "" })).toEqual({
      ok: false,
      error: "bad-zone",
    });
  });

  it("reads anything but a string as empty rather than coercing it", () => {
    // `FormData.get` can hand back a File, and a server action is a public POST.
    // 1600 must not become "1600", and a missing start is still half a window.
    expect(parseContactWindow({ from: 1600, until: "20:00", timeZone: "Asia/Dubai" })).toEqual({
      ok: false,
      error: "incomplete",
    });
  });
});

describe("contactWindowNow", () => {
  it("is null for a family that never set a window", () => {
    expect(contactWindowNow({ contactFrom: null, contactUntil: null, contactTimezone: null }, NOW)).toBeNull();
    expect(contactWindowNow(null, NOW)).toBeNull();
  });

  it("judges the window in the family's zone, not the operator's", () => {
    // 15:30 in Kolkata is inside 15:00-20:00 for an Indian family; the same
    // instant is 14:00 in Dubai, outside the same hours for a Gulf family.
    const india = contactWindowNow(
      { contactFrom: "15:00", contactUntil: "20:00", contactTimezone: "Asia/Kolkata" },
      NOW,
    );
    const dubai = contactWindowNow(
      { contactFrom: "15:00", contactUntil: "20:00", contactTimezone: "Asia/Dubai" },
      NOW,
    );
    expect(india?.open).toBe(true);
    expect(dubai?.open).toBe(false);
    expect(dubai?.sentence).toBe(
      "Call between 15:00 and 20:00 GST (Asia/Dubai). It is 14:00 there now, outside their window.",
    );
  });

  it("opens at the start and closes at the end", () => {
    // The end is exclusive: "until 14:00" is over at 14:00. An inclusive end
    // would put a call in the minute the family said was the last free one.
    const at = (from: string, until: string) =>
      contactWindowNow({ contactFrom: from, contactUntil: until, contactTimezone: "Asia/Dubai" }, NOW)?.open;
    expect(at("14:00", "18:00")).toBe(true);
    expect(at("10:00", "14:00")).toBe(false);
  });

  it("treats a window it cannot read as closed, and says so", () => {
    // Unknown is a reason to message first. Defaulting to "open" would turn a
    // bad write into permission to call at any hour.
    for (const row of [
      { contactFrom: "16:00", contactUntil: "20:00", contactTimezone: "Mars/Olympus_Mons" },
      { contactFrom: "16:00", contactUntil: null, contactTimezone: "Asia/Dubai" },
      { contactFrom: "20:00", contactUntil: "16:00", contactTimezone: "Asia/Dubai" },
    ]) {
      expect(contactWindowNow(row, NOW)).toEqual({
        open: false,
        sentence: "They set a calling window we cannot read. Message them before you call.",
      });
    }
  });
});
