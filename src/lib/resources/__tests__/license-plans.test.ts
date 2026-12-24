import { describe, expect, it } from "vitest";
import { plansFor, quote } from "../license-plans";

describe("multi-login plans", () => {
  it("prices seats as a share of the single price", () => {
    expect(quote(119, "group", 4)).toEqual({ plan: "group", seats: 4, seatUsd: 77.35, totalUsd: 309.4, savingUsd: 166.6 });
    expect(quote(119, "tutor", 10)?.totalUsd).toBe(595);
    expect(quote(119, "school", 100)?.seatUsd).toBe(41.65);
  });

  it("costs more in total than one learner, less per learner", () => {
    const q = quote(99, "tutor", 3)!;
    expect(q.totalUsd).toBeGreaterThan(99);
    expect(q.seatUsd).toBeLessThan(99);
  });

  it("refuses seat counts outside the plan", () => {
    expect(quote(119, "group", 1)).toBeNull();
    expect(quote(119, "group", 6)).toBeNull();
    expect(quote(119, "school", 9)).toBeNull();
    expect(quote(119, "tutor", 2.5)).toBeNull();
    expect(quote(0, "tutor", 5)).toBeNull();
  });

  it("takes per-product overrides, and can switch a plan off", () => {
    expect(quote(100, "group", 3, { group: { share: 0.9 } })?.seatUsd).toBe(90);
    expect(quote(100, "school", 20, { school: { off: true } })).toBeNull();
    expect(plansFor({ tutor: { minSeats: 5, maxSeats: 3 } }).find((p) => p.key === "tutor")).toMatchObject({ minSeats: 5, maxSeats: 30 });
  });
});
