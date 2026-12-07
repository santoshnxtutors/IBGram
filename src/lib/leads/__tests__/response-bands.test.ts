import { describe, expect, it } from "vitest";

import { buildResponseBands, formatShare } from "../response-bands";

/**
 * The response-time bands the spec puts on the home page.
 *
 * Two properties carry the weight, and both are about not flattering
 * ourselves:
 *
 *   1. **An unclocked lead is never counted as a success.** A lead with no SLA
 *      policy is unmeasured, not on time. Folding it into "answered in time"
 *      is how a console reports a perfect record while half the pipeline has
 *      no clock at all.
 *   2. **Nothing answered reads as "nothing answered", not 0%.** Zero is a
 *      claim about performance; null is an absence of data, and a lead reading
 *      this at 9am on launch day must be able to tell the two apart.
 */

const EMPTY = { onTime: 0, late: 0, waiting: 0, breached: 0, unclocked: 0 };

describe("buildResponseBands", () => {
  it("measures only what has a clock", () => {
    const bands = buildResponseBands({ onTime: 10, late: 2, waiting: 3, breached: 1, unclocked: 7 });
    // 16, not 23: the unclocked leads are shown but not in the denominator.
    expect(bands.measured).toBe(16);
  });

  it("never counts an unclocked lead as on time", () => {
    const bands = buildResponseBands({ ...EMPTY, unclocked: 9 });
    const onTime = bands.bands.find((b) => b.key === "onTime")!;
    expect(onTime.count).toBe(0);
    expect(bands.onTimeRate).toBeNull();
  });

  it("shows the unclocked band only when there is something in it", () => {
    expect(buildResponseBands({ ...EMPTY, unclocked: 3 }).bands.map((b) => b.key)).toContain("unclocked");
    expect(buildResponseBands({ ...EMPTY, onTime: 3 }).bands.map((b) => b.key)).not.toContain("unclocked");
  });

  it("rates on time against everything ANSWERED, not everything measured", () => {
    // 8 on time, 2 late, 90 still waiting. The answer rate is 80%, not 8%:
    // leads still inside their window are not failures yet.
    const bands = buildResponseBands({ onTime: 8, late: 2, waiting: 90, breached: 0, unclocked: 0 });
    expect(bands.onTimeRate).toBeCloseTo(0.8, 10);
  });

  it("gives no rate at all when nothing has been answered", () => {
    const bands = buildResponseBands({ ...EMPTY, waiting: 40 });
    expect(bands.onTimeRate).toBeNull();
  });

  it("flags attention for a breach or a late answer, and not otherwise", () => {
    expect(buildResponseBands({ ...EMPTY, breached: 1 }).needsAttention).toBe(true);
    expect(buildResponseBands({ ...EMPTY, late: 1 }).needsAttention).toBe(true);
    // Waiting is not failing: those leads are still inside their window.
    expect(buildResponseBands({ ...EMPTY, waiting: 50 }).needsAttention).toBe(false);
    expect(buildResponseBands({ ...EMPTY, onTime: 50 }).needsAttention).toBe(false);
  });

  it("shares sum to the measured whole", () => {
    const bands = buildResponseBands({ onTime: 5, late: 3, waiting: 2, breached: 2, unclocked: 4 });
    const total = bands.bands
      .filter((b) => b.key !== "unclocked")
      .reduce((sum, b) => sum + (b.share ?? 0), 0);
    expect(total).toBeCloseTo(1, 10);
  });

  it("gives every band a link an operator can act on", () => {
    const bands = buildResponseBands({ onTime: 1, late: 1, waiting: 1, breached: 1, unclocked: 1 });
    for (const band of bands.bands) {
      expect(band.href, band.key).toMatch(/^\/admin\/demand/);
    }
  });

  it("returns null shares rather than NaN on an empty board", () => {
    // 0/0 is NaN, which renders as "NaN%" — the classic empty-dashboard bug.
    const bands = buildResponseBands(EMPTY);
    expect(bands.bands.every((b) => b.share === null)).toBe(true);
  });
});

describe("formatShare", () => {
  it("shows an em dash where there is nothing to divide", () => {
    expect(formatShare(null)).toBe("—");
  });

  it("keeps a decimal for small shares, so 0.4% does not read as 0%", () => {
    expect(formatShare(0.004)).toBe("0.4%");
    expect(formatShare(0.5)).toBe("50%");
    expect(formatShare(1)).toBe("100%");
  });

  it("shows a true zero as 0%, not as a decimal", () => {
    expect(formatShare(0)).toBe("0%");
  });
});
