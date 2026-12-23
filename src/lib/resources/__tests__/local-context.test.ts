import { describe, expect, it } from "vitest";
import { localContextWarnings } from "../validate";
import type { ImportQuestion } from "../types";

const q = (code: string, stem: string) => ({ code, stem, parts: [] }) as unknown as ImportQuestion;

describe("localContextWarnings", () => {
  it("flags rupees, Indian default names and cities", () => {
    const warnings = localContextWarnings([
      q("A-1", "Ravi buys 3 pens for ₹45."),
      q("A-2", "A train leaves Delhi at 09:00."),
      q("A-3", "The cost is 2 lakh."),
    ]);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toContain("A-1");
  });

  it("finds a name that starts a new paragraph", () => {
    const warnings = localContextWarnings([q("D-1", "The table shows the data.\n\nPriya measures each plant."), q("D-2", "First line.\nAnil repeats the test.")]);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("Priya");
  });

  it("leaves international settings alone", () => {
    expect(localContextWarnings([q("B-1", "Sofia books a hotel in Kyoto for 14 000 yen a night."), q("B-2", "Rajasthan-free: Rajiv and Ravioli are not names on the list.")])).toEqual([]);
  });

  it("caps the list at 20 lines plus a count", () => {
    const many = Array.from({ length: 25 }, (_, i) => q(`C-${i}`, "Costs ₹10."));
    const warnings = localContextWarnings(many);
    expect(warnings).toHaveLength(21);
    expect(warnings[20]).toContain("5 more");
  });
});
