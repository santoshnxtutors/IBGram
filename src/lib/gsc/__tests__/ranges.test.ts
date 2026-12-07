import { describe, expect, it } from "vitest";

import {
  DEFAULT_RANGE_DAYS,
  GSC_DATA_LAG_DAYS,
  dayCount,
  describeRange,
  parseRangeDays,
  previousWindow,
  recentWindow,
} from "../ranges";

const NOW = new Date("2026-11-14T09:30:00Z");

describe("recentWindow", () => {
  it("ends three days back, because that is when Search Console settles", () => {
    expect(recentWindow(28, NOW).endDate).toBe("2026-11-11");
    expect(GSC_DATA_LAG_DAYS).toBe(3);
  });

  it("covers exactly the number of days asked for, both ends inclusive", () => {
    for (const days of [7, 28, 90]) {
      expect(dayCount(recentWindow(days, NOW)), `${days}-day window`).toBe(days);
    }
  });

  it("crosses a month and a year boundary without drifting", () => {
    // 2026-01-02 minus 3 days of lag is 2025-12-30; seven days back is 12-24.
    expect(recentWindow(7, new Date("2026-01-02T00:00:00Z"))).toEqual({
      startDate: "2025-12-24",
      endDate: "2025-12-30",
    });
  });

  it("never returns a zero-length window", () => {
    expect(dayCount(recentWindow(0, NOW))).toBe(1);
    expect(dayCount(recentWindow(-5, NOW))).toBe(1);
  });
});

describe("previousWindow", () => {
  it("abuts the current window instead of overlapping it", () => {
    const current = recentWindow(28, NOW);
    const previous = previousWindow(current);

    expect(previous.endDate < current.startDate).toBe(true);
    // One day apart exactly: a shared day would be counted in both halves of
    // the delta, which is the whole number anyone reads.
    expect(dayCount({ startDate: previous.endDate, endDate: current.startDate })).toBe(2);
  });

  it("is the same length as the window it precedes", () => {
    for (const days of [7, 28, 90]) {
      const current = recentWindow(days, NOW);
      expect(dayCount(previousWindow(current)), `${days}-day comparison`).toBe(days);
    }
  });
});

describe("parseRangeDays", () => {
  it("accepts the presets", () => {
    expect(parseRangeDays("7")).toBe(7);
    expect(parseRangeDays("90")).toBe(90);
  });

  it("falls back to the default for junk, arrays and absence", () => {
    expect(parseRangeDays(undefined)).toBe(DEFAULT_RANGE_DAYS);
    expect(parseRangeDays("")).toBe(DEFAULT_RANGE_DAYS);
    expect(parseRangeDays("365")).toBe(DEFAULT_RANGE_DAYS);
    expect(parseRangeDays("'; DROP TABLE")).toBe(DEFAULT_RANGE_DAYS);
    expect(parseRangeDays(["28", "7"])).toBe(28);
  });
});

describe("describeRange", () => {
  it("names both ends and keeps the year once", () => {
    expect(describeRange({ startDate: "2026-10-15", endDate: "2026-11-11" })).toBe(
      "15 Oct – 11 Nov 2026",
    );
  });

  it("shows both years when the window straddles one", () => {
    expect(describeRange({ startDate: "2025-12-24", endDate: "2026-01-02" })).toBe(
      "24 Dec 2025 – 2 Jan 2026",
    );
  });
});
