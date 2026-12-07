import { describe, expect, it } from "vitest";

import { scoreCommand } from "../command-search";
import { NAV_ITEMS } from "../nav";

/** What the palette would show for a query, best first. */
function search(query: string): string[] {
  return NAV_ITEMS.map((item) => ({ item, score: scoreCommand(query, item.label, item.keywords, item.group) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label))
    .map((entry) => entry.item.label);
}

describe("scoreCommand", () => {
  it("lists everything for an empty query", () => {
    expect(scoreCommand("", "Tutors")).toBeGreaterThan(0);
    expect(scoreCommand("   ", "Tutors")).toBeGreaterThan(0);
  });

  it("ranks exact over prefix over substring", () => {
    const exact = scoreCommand("tutors", "Tutors");
    const prefix = scoreCommand("tut", "Tutors");
    const substring = scoreCommand("utor", "Tutors");
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(substring);
  });

  it("is case insensitive", () => {
    expect(scoreCommand("TUTORS", "Tutors")).toBe(scoreCommand("tutors", "Tutors"));
  });

  it("matches the start of any word", () => {
    expect(scoreCommand("app", "Job applications")).toBeGreaterThan(0);
    expect(scoreCommand("signups", "Tutor signups")).toBeGreaterThan(0);
  });

  it("searches keywords and group names", () => {
    expect(scoreCommand("razorpay", "Payments", "razorpay orders revenue", "Money")).toBeGreaterThan(0);
    expect(scoreCommand("teachers", "Tutors", "teachers staff", "People")).toBeGreaterThan(0);
  });

  it("ranks a label hit above a keyword hit", () => {
    const label = scoreCommand("payments", "Payments", "", "Money");
    const keyword = scoreCommand("payments", "Leads", "payments enquiries", "Demand");
    expect(label).toBeGreaterThan(keyword);
  });

  it("requires every term of a multi-word query to appear", () => {
    expect(scoreCommand("tutor seo", "Tutor reach", "profile pages seo", "People")).toBeGreaterThan(0);
    expect(scoreCommand("tutor spaceship", "Tutor reach", "profile pages seo", "People")).toBe(0);
  });

  it("supports subsequence matching for initials", () => {
    expect(scoreCommand("tsp", "Tutor signups")).toBeGreaterThan(0);
  });

  it("returns zero when nothing matches", () => {
    expect(scoreCommand("zzzzqqq", "Tutors", "teachers", "People")).toBe(0);
  });

  it("prefers the shorter label when both match equally", () => {
    expect(scoreCommand("tutor", "Tutors")).toBeGreaterThan(scoreCommand("tutor", "Tutor applications"));
  });
});

describe("palette results", () => {
  it("puts the obvious destination first", () => {
    expect(search("tutors")[0]).toBe("Tutors");
    expect(search("payments")[0]).toBe("Payments");
    expect(search("blog")[0]).toBe("Blog");
    expect(search("settings")[0]).toBe("Settings");
  });

  it("finds a page by what an operator would actually type", () => {
    expect(search("razorpay")).toContain("Payments");
    expect(search("csv")).toContain("Imports");
    expect(search("images")).toContain("Media library");
    expect(search("who did what")).toContain("Audit logs");
  });

  it("returns nothing for gibberish rather than everything", () => {
    expect(search("qqqzzzxxx")).toEqual([]);
  });
});
