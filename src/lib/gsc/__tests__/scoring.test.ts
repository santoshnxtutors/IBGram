import { describe, expect, it } from "vitest";

import {
  INSPECTION_DAILY_LIMIT,
  aggregate,
  ctrOpportunities,
  expectedCtr,
  isBrandQuery,
  positionMovement,
  quotaLedger,
  spendableCalls,
  type SearchRow,
} from "../scoring";

const row = (
  keys: string[],
  impressions: number,
  clicks: number,
  position: number,
): SearchRow => ({ keys, impressions, clicks, position, ctr: impressions ? clicks / impressions : 0 });

describe("aggregate", () => {
  it("weights position by impressions, not by row count", () => {
    const totals = aggregate([row(["/a"], 4, 0, 2), row(["/b"], 4000, 0, 30)]);
    // A plain mean would say 16. The site is really sitting near 30.
    expect(totals.position).toBeCloseTo(29.97, 1);
    expect(totals.impressions).toBe(4004);
  });

  it("does not divide by zero on an empty set", () => {
    expect(aggregate([])).toEqual({ clicks: 0, impressions: 0, ctr: 0, position: 0 });
  });
});

describe("expectedCtr", () => {
  it("decreases monotonically down the first page", () => {
    for (let position = 2; position <= 10; position += 1) {
      expect(expectedCtr(position)).toBeLessThan(expectedCtr(position - 1));
    }
  });

  it("keeps decaying past the first page instead of flattening", () => {
    expect(expectedCtr(40)).toBeLessThan(expectedCtr(11));
    expect(expectedCtr(40)).toBeGreaterThan(0);
  });
});

describe("ctrOpportunities", () => {
  const totals = [
    // Ranks well, earns nothing — the whole point of the board.
    row(["https://www.ibgram.com/uae/"], 200, 1, 3),
    // Ranks worse, more impressions. The script sorted this first; it is
    // leaving far fewer clicks behind.
    row(["https://www.ibgram.com/mumbai/"], 300, 2, 14),
    // Healthy CTR — excluded.
    row(["https://www.ibgram.com/blog/"], 500, 90, 4),
    // Too deep to rescue with a title — excluded.
    row(["https://www.ibgram.com/deep/"], 900, 0, 40),
    // Too little data to read — excluded.
    row(["https://www.ibgram.com/thin/"], 10, 0, 2),
  ];
  const queries = [
    row(["https://www.ibgram.com/uae/", "ib tutor dubai"], 120, 1, 3),
    row(["https://www.ibgram.com/uae/", "ib tuition uae"], 80, 0, 4),
  ];

  it("keeps only pages that rank, have data, and are not converting", () => {
    expect(ctrOpportunities(totals, queries).map((o) => o.url)).toEqual([
      "https://www.ibgram.com/uae/",
      "https://www.ibgram.com/mumbai/",
    ]);
  });

  it("ranks by missed clicks, not by raw impressions", () => {
    const [first, second] = ctrOpportunities(totals, queries);
    expect(first!.url).toContain("/uae/");
    expect(first!.missedClicks).toBeGreaterThan(second!.missedClicks);
    expect(second!.impressions).toBeGreaterThan(first!.impressions);
  });

  it("attaches the queries Google actually matched, biggest first", () => {
    const [first] = ctrOpportunities(totals, queries);
    expect(first!.queries.map((q) => q.query)).toEqual(["ib tutor dubai", "ib tuition uae"]);
  });

  it("never reports negative missed clicks", () => {
    const over = [row(["https://www.ibgram.com/x/"], 100, 1, 15)];
    expect(ctrOpportunities(over, []).every((o) => o.missedClicks >= 0)).toBe(true);
  });

  it("honours overridden thresholds", () => {
    expect(ctrOpportunities(totals, queries, { maxPosition: 5 }).map((o) => o.url)).toEqual([
      "https://www.ibgram.com/uae/",
    ]);
  });
});

describe("positionMovement", () => {
  const current = [row(["/a"], 100, 5, 4), row(["/b"], 100, 1, 18), row(["/c"], 100, 0, 9)];
  const previous = [row(["/a"], 90, 2, 9), row(["/b"], 90, 4, 11), row(["/d"], 120, 7, 6)];

  it("reads a move up the page as a positive delta", () => {
    const a = positionMovement(current, previous).find((m) => m.key === "/a");
    expect(a!.delta).toBe(5);
    expect(a!.state).toBe("gained");
  });

  it("reads a move down the page as a loss", () => {
    const b = positionMovement(current, previous).find((m) => m.key === "/b");
    expect(b!.delta).toBe(-7);
    expect(b!.state).toBe("lost");
  });

  it("reports a row that disappeared, rather than silently dropping it", () => {
    const d = positionMovement(current, previous).find((m) => m.key === "/d");
    expect(d!.state).toBe("dropped");
    expect(d!.previousImpressions).toBe(120);
    expect(d!.impressions).toBe(0);
  });

  it("marks a row with no previous window as new", () => {
    const c = positionMovement(current, previous).find((m) => m.key === "/c");
    expect(c!.state).toBe("new");
    expect(c!.delta).toBeNull();
  });

  it("ignores rows below the impression floor in both windows", () => {
    const keys = positionMovement([row(["/tiny"], 3, 0, 5)], [row(["/tiny"], 2, 0, 9)]).map(
      (m) => m.key,
    );
    expect(keys).toEqual([]);
  });

  it("calls a sub-band wobble flat instead of a move", () => {
    const flat = positionMovement([row(["/a"], 100, 1, 4.2)], [row(["/a"], 100, 1, 4)]);
    expect(flat[0]!.state).toBe("flat");
  });

  it("orders by the size of the move, either direction", () => {
    const ordered = positionMovement(current, previous).map((m) => m.key);
    expect(ordered.slice(0, 2)).toEqual(["/b", "/a"]);
  });
});

describe("quotaLedger", () => {
  it("defaults to the documented URL Inspection cap", () => {
    expect(INSPECTION_DAILY_LIMIT).toBe(2000);
    expect(quotaLedger(0).limit).toBe(2000);
  });

  it("reports what is left and when it is gone", () => {
    expect(quotaLedger(1999)).toMatchObject({ remaining: 1, exhausted: false });
    expect(quotaLedger(2000)).toMatchObject({ remaining: 0, exhausted: true });
  });

  it("clamps a count that has run past the ceiling instead of going negative", () => {
    const quota = quotaLedger(5000);
    expect(quota.remaining).toBe(0);
    expect(quota.used).toBe(2000);
    expect(quota.fraction).toBe(1);
  });

  it("never lets a caller spend more than remains", () => {
    expect(spendableCalls(quotaLedger(1990), 50)).toBe(10);
    expect(spendableCalls(quotaLedger(2000), 50)).toBe(0);
    expect(spendableCalls(quotaLedger(0), -5)).toBe(0);
  });
});

describe("isBrandQuery", () => {
  it("catches the spellings the property actually receives", () => {
    for (const query of ["ibgram", "ib gram", "IB-Gram reviews", "ibgram.com"]) {
      expect(isBrandQuery(query), query).toBe(true);
    }
  });

  it("leaves non-brand demand alone", () => {
    for (const query of ["ib tutor gurgaon", "igcse maths tuition", "ib diploma help"]) {
      expect(isBrandQuery(query), query).toBe(false);
    }
  });
});
