import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({}), usePathname: () => "/tutors" }));

import { rateInUsd } from "../TutorsClient";

describe("rateInUsd", () => {
  it("converts a rupee rate and keeps the unit", () => {
    expect(rateInUsd("₹1600/hr", 0.012)).toBe("≈ $19/hr");
    expect(rateInUsd("₹1,600/hr", 0.012)).toBe("≈ $19/hr");
  });

  it("offers nothing without a rate or for a non-rupee price", () => {
    expect(rateInUsd("₹1600/hr", null)).toBeNull();
    expect(rateInUsd("$20/hr", 0.012)).toBeNull();
    expect(rateInUsd("On request", 0.012)).toBeNull();
  });
});
