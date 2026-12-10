import { describe, expect, it } from "vitest";

import {
  DEFAULT_RANGE_DAYS,
  GSC_DATA_LAG_DAYS,
  GSC_HISTORY_MONTHS,
  customWindow,
  dataBounds,
  dayCount,
  describeComparison,
  describeRange,
  monthsBefore,
  parseRangeDays,
  parseRangeSelection,
  previousWindow,
  recentWindow,
  yearAgoWindow,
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

describe("dataBounds — what Search Console can answer for", () => {
  it("ends at the 3-day lag and starts 16 calendar months back", () => {
    expect(dataBounds(NOW)).toEqual({ startDate: "2025-07-14", endDate: "2026-11-11" });
    expect(GSC_HISTORY_MONTHS).toBe(16);
  });

  it("lands on a month's last day when the day does not exist there", () => {
    // 30 Jun 2027 minus 16 months is 30 Feb 2026, which is 28 Feb — not 2 March.
    expect(dataBounds(new Date("2027-06-30T12:00:00Z")).startDate).toBe("2026-02-28");
    expect(monthsBefore(new Date("2026-03-31T00:00:00Z"), 1).toISOString().slice(0, 10)).toBe("2026-02-28");
  });
});

describe("customWindow", () => {
  it("takes a window inside the data as given", () => {
    expect(customWindow("2026-10-01", "2026-10-31", NOW)).toEqual({
      ok: true,
      range: { startDate: "2026-10-01", endDate: "2026-10-31" },
      note: null,
    });
  });

  it("pulls an end past the 3-day lag back to the last settled day, and says so", () => {
    const result = customWindow("2026-11-01", "2026-11-14", NOW);
    expect(result).toMatchObject({ ok: true, range: { startDate: "2026-11-01", endDate: "2026-11-11" } });
    expect(result.ok && result.note).toContain("2026-11-11");
  });

  it("pulls a start past the 16-month horizon forward, and says so", () => {
    const result = customWindow("2024-01-01", "2025-12-31", NOW);
    expect(result).toMatchObject({ ok: true, range: { startDate: "2025-07-14", endDate: "2025-12-31" } });
    expect(result.ok && result.note).toContain("furthest back");
  });

  it("refuses a window with nothing to pull it in to", () => {
    expect(customWindow("2026-11-12", "2026-11-14", NOW)).toMatchObject({ ok: false });
    expect(customWindow("2024-01-01", "2025-07-13", NOW)).toMatchObject({ ok: false });
  });

  it("refuses backwards, half-given and impossible dates", () => {
    expect(customWindow("2026-10-31", "2026-10-01", NOW)).toEqual({ ok: false, error: "The start date is after the end date." });
    expect(customWindow("2026-10-01", undefined, NOW)).toMatchObject({ ok: false });
    expect(customWindow("2026-02-30", "2026-03-05", NOW)).toMatchObject({ ok: false });
    expect(customWindow("01/10/2026", "2026-10-31", NOW)).toMatchObject({ ok: false });
  });
});

describe("yearAgoWindow", () => {
  it("compares the same calendar dates a year earlier", () => {
    expect(yearAgoWindow({ startDate: "2026-10-15", endDate: "2026-11-11" })).toEqual({
      startDate: "2025-10-15",
      endDate: "2025-11-11",
    });
  });

  it("maps 29 February to 28 February", () => {
    expect(yearAgoWindow({ startDate: "2028-02-29", endDate: "2028-03-01" })).toEqual({
      startDate: "2027-02-28",
      endDate: "2027-03-01",
    });
  });
});

describe("parseRangeSelection", () => {
  it("defaults to the 28-day preset against the previous period", () => {
    const selection = parseRangeSelection({}, { now: NOW });
    expect(selection).toMatchObject({
      days: 28,
      comparison: "previous",
      range: recentWindow(28, NOW),
      previous: previousWindow(recentWindow(28, NOW)),
      params: { range: "28" },
      note: null,
      comparisonNote: null,
    });
  });

  it("honours a board's own default preset", () => {
    expect(parseRangeSelection({}, { now: NOW, fallbackDays: 90 }).days).toBe(90);
  });

  it("lets valid custom dates win over the preset and carries them in the params", () => {
    const selection = parseRangeSelection({ range: "7", from: "2026-09-01", to: "2026-09-30" }, { now: NOW });
    expect(selection.days).toBeNull();
    expect(selection.range).toEqual({ startDate: "2026-09-01", endDate: "2026-09-30" });
    expect(selection.params).toEqual({ from: "2026-09-01", to: "2026-09-30" });
  });

  it("falls back to the preset with a sentence when the custom dates are refused", () => {
    const selection = parseRangeSelection({ range: "7", from: "2026-09-30", to: "2026-09-01" }, { now: NOW });
    expect(selection.days).toBe(7);
    expect(selection.note).toContain("start date is after the end date");
  });

  it("compares year over year on ?compare=year and keeps that in the params", () => {
    const selection = parseRangeSelection({ range: "28", compare: "year" }, { now: NOW });
    expect(selection.previous).toEqual({ startDate: "2025-10-15", endDate: "2025-11-11" });
    expect(selection.params).toEqual({ range: "28", compare: "year" });
    expect(describeComparison(selection)).toContain("a year earlier");
  });

  it("warns when the year-ago window reaches past the 16 months Search Console keeps", () => {
    const selection = parseRangeSelection({ from: "2025-08-01", to: "2025-09-01", compare: "year" }, { now: NOW });
    expect(selection.previous.startDate).toBe("2024-08-01");
    expect(selection.comparisonNote).toContain("16 months");
  });
});

