import { describe, expect, it } from "vitest";

import { buildFunnel, formatRate, overallConversion, type StageCount } from "../funnel";

/**
 * The funnel.
 *
 * The phase's own completion criterion is that "the funnel reconciles exactly
 * to the leads ledger", so reconciliation is the property under test, not a
 * nicety. A funnel whose numbers do not add up to the table it came from is
 * worse than no funnel — somebody plans hiring against it.
 *
 * Two rules make that hold, and both are easy to get wrong:
 *
 *   1. **Every lead lands in exactly one bucket.** Buckets are "furthest point
 *      reached", not "passed through"; counting a paid lead under Enquiry as
 *      well as Paid doubles it.
 *   2. **An unrecognised stage is surfaced, never dropped.** Dropping it is
 *      precisely how the total stops matching.
 */

function counts(entries: Record<string, number>): StageCount[] {
  return Object.entries(entries).map(([stage, count]) => ({ stage, count, value: count * 1000 }));
}

describe("reconciliation", () => {
  it("sums to the ledger total", () => {
    const funnel = buildFunnel(counts({ new: 10, contacted: 6, qualified: 4, demo: 3, won: 2, lost: 5 }));
    expect(funnel.total).toBe(30);
    expect(funnel.steps.reduce((sum, step) => sum + step.count, 0)).toBe(30);
    expect(funnel.reconciles).toBe(true);
  });

  it("surfaces an unrecognised stage instead of dropping it", () => {
    const funnel = buildFunnel(counts({ new: 10, nurturing: 3 }));
    expect(funnel.unknown).toEqual([{ stage: "nurturing", count: 3, value: 3000 }]);
    // Still reconciles, because the stray rows are counted, just not charted.
    expect(funnel.reconciles).toBe(true);
    expect(funnel.total).toBe(13);
  });

  it("reconciles an empty ledger", () => {
    const funnel = buildFunnel([]);
    expect(funnel.total).toBe(0);
    expect(funnel.reconciles).toBe(true);
    expect(funnel.steps.every((step) => step.count === 0)).toBe(true);
  });

  it("merges duplicate rows for one stage rather than letting the last win", () => {
    // A grouped query split by another dimension can legitimately return the
    // same stage twice. Overwriting would lose the first group entirely.
    const funnel = buildFunnel([
      { stage: "new", count: 4, value: 400 },
      { stage: "new", count: 6, value: 600 },
    ]);
    expect(funnel.steps[0]!.count).toBe(10);
    expect(funnel.steps[0]!.value).toBe(1000);
    expect(funnel.reconciles).toBe(true);
  });
});

describe("reached", () => {
  it("counts a stage plus everything further along", () => {
    const funnel = buildFunnel(counts({ new: 10, contacted: 6, qualified: 4, demo: 3, won: 2 }));
    const step = (key: string) => funnel.steps.find((s) => s.key === key)!;

    expect(step("new").reached).toBe(25); // everything
    expect(step("contacted").reached).toBe(15);
    expect(step("qualified").reached).toBe(9);
    expect(step("demo").reached).toBe(5);
    expect(step("won").reached).toBe(2);
  });

  it("keeps lost out of the chain", () => {
    // A lost lead did reach the stage it died at, but counting it as progress
    // would make conversion to Paid read HIGHER the more business was lost.
    const withLost = buildFunnel(counts({ new: 10, won: 2, lost: 50 }));
    const withoutLost = buildFunnel(counts({ new: 10, won: 2 }));
    const paid = (f: typeof withLost) => f.steps.find((s) => s.key === "won")!.reached;
    expect(paid(withLost)).toBe(paid(withoutLost));
  });

  it("still reports lost as its own step", () => {
    const funnel = buildFunnel(counts({ new: 10, lost: 4 }));
    const lost = funnel.steps.find((s) => s.key === "lost")!;
    expect(lost.count).toBe(4);
    // No rate: "conversion to lost" is not a number anybody wants.
    expect(lost.conversionFromPrevious).toBeNull();
  });

  it("omits the lost step entirely when nothing was lost", () => {
    const funnel = buildFunnel(counts({ new: 10, won: 2 }));
    expect(funnel.steps.find((s) => s.key === "lost")).toBeUndefined();
  });
});

describe("conversion between steps", () => {
  it("is the share of the step before it", () => {
    const funnel = buildFunnel(counts({ new: 10, contacted: 6, qualified: 4 }));
    const contacted = funnel.steps.find((s) => s.key === "contacted")!;
    // 10 reached contacted-or-beyond out of 20 that reached new-or-beyond.
    expect(contacted.conversionFromPrevious).toBeCloseTo(10 / 20, 10);
  });

  it("has no rate for the first step", () => {
    const funnel = buildFunnel(counts({ new: 10 }));
    expect(funnel.steps[0]!.conversionFromPrevious).toBeNull();
  });

  it("counts a later stage toward every earlier step's reach", () => {
    // A lead sitting at "qualified" certainly got past "new". Its rate into
    // "contacted" is therefore 100%, not undefined.
    const funnel = buildFunnel(counts({ qualified: 5 }));
    const step = (key: string) => funnel.steps.find((s) => s.key === key)!;
    expect(step("new").reached).toBe(5);
    expect(step("contacted").conversionFromPrevious).toBe(1);
  });

  it("returns null rather than dividing by zero", () => {
    // Everything lost: nothing is in the chain at all, so there is no
    // denominator and the rate is undefined rather than 0%.
    const funnel = buildFunnel(counts({ lost: 5 }));
    const contacted = funnel.steps.find((s) => s.key === "contacted")!;
    expect(funnel.steps.find((s) => s.key === "new")!.reached).toBe(0);
    expect(contacted.conversionFromPrevious).toBeNull();
  });
});

describe("overallConversion", () => {
  it("is paid over enquiries", () => {
    const funnel = buildFunnel(counts({ new: 10, contacted: 5, won: 5 }));
    // 5 paid out of 20 that entered the funnel.
    expect(overallConversion(funnel)).toBeCloseTo(5 / 20, 10);
  });

  it("is null, not zero, when there is nothing to measure", () => {
    // Zero is a claim about performance; null is the truth.
    expect(overallConversion(buildFunnel([]))).toBeNull();
  });

  it("is zero when there are enquiries and none converted", () => {
    expect(overallConversion(buildFunnel(counts({ new: 10 })))).toBe(0);
  });
});

describe("formatRate", () => {
  it("shows an em dash where there is nothing to divide", () => {
    expect(formatRate(null)).toBe("—");
  });

  it("keeps a decimal for small rates, so 0.4% does not read as 0%", () => {
    expect(formatRate(0.004)).toBe("0.4%");
    expect(formatRate(0.5)).toBe("50%");
    expect(formatRate(1)).toBe("100%");
  });
});
