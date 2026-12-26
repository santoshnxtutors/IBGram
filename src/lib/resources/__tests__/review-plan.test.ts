import { describe, expect, it } from "vitest";

import { afterReview, commandTermsIn, isDue, planFor } from "../review-plan";

const now = new Date("2026-12-26T10:00:00Z");
const days = (d: Date | null) => (d ? (d.getTime() - now.getTime()) / 86_400_000 : null);

describe("remind me later", () => {
  it("turns each choice into a time", () => {
    expect(planFor("none", now)).toEqual({ remindAt: null, step: 0, smart: false });
    expect(days(planFor("tomorrow", now)!.remindAt)).toBe(1);
    expect(days(planFor("3-days", now)!.remindAt)).toBe(3);
    expect(days(planFor("week", now)!.remindAt)).toBe(7);
    expect(planFor("smart", now)).toMatchObject({ smart: true, step: 0 });
    expect(days(planFor({ date: "2027-01-05T10:00:00Z" }, now)!.remindAt)).toBe(10);
  });
  it("refuses the past, the far future and nonsense", () => {
    for (const bad of [{ date: "2026-12-25T10:00:00Z" }, { date: "2029-01-01T00:00:00Z" }, { date: "soon" }, { date: 5 }, "often", null, undefined]) expect(planFor(bad, now)).toBeNull();
  });
});

describe("after a review", () => {
  it("spaces a smart item out, then finishes it", () => {
    let item = { step: 0, smart: true };
    const gaps: (number | null)[] = [];
    for (let i = 0; i < 4; i += 1) {
      const next = afterReview(item, true, now);
      gaps.push(days(next.remindAt));
      expect(next.done).toBe(i === 3);
      item = next;
    }
    expect(gaps).toEqual([3, 7, 21, null]);
  });
  it("brings a tricky one back tomorrow, from the start", () => {
    const next = afterReview({ step: 2, smart: true }, false, now);
    expect(next).toMatchObject({ step: 0, smart: true, done: false });
    expect(days(next.remindAt)).toBe(1);
  });
  it("keeps a one-reminder item on the list without another reminder", () => {
    expect(afterReview({ step: 0, smart: false }, true, now)).toEqual({ remindAt: null, step: 0, smart: false, done: false });
  });
  it("knows what is due", () => {
    expect(isDue({ remindAt: now }, now.getTime())).toBe(true);
    expect(isDue({ remindAt: "2026-12-27T10:00:00Z" }, now.getTime())).toBe(false);
    expect(isDue({ remindAt: null }, now.getTime())).toBe(false);
  });
});

describe("command terms", () => {
  it("reads them from the parts, whole words only", () => {
    expect(commandTermsIn([{ text: "Show  that $x=2$." }, { text: "Hence find y." }])).toEqual(["Show that", "Hence"]);
    expect(commandTermsIn([{ text: "Find the estimated improvement; show your working." }])).toEqual([]);
  });
});
