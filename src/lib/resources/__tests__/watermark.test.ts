import { describe, expect, it } from "vitest";
import { studentCode, watermarkDate, watermarkTile } from "../watermark";

describe("watermark", () => {
  it("gives every account one stable, unambiguous code", () => {
    const a = studentCode("cm4x9a2b10000abcd");
    expect(a).toMatch(/^IBG-[2-9A-HJKMNP-Z]{6}$/);
    expect(studentCode("cm4x9a2b10000abcd")).toBe(a);
    expect(studentCode("cm4x9a2b10000abce")).not.toBe(a);
    const many = new Set(Array.from({ length: 5000 }, (_, i) => studentCode(`user-${i}`)));
    expect(many.size).toBeGreaterThan(4990);
  });

  it("writes one escaped identity line and one microprint row per tile", () => {
    const tile = decodeURIComponent(watermarkTile({ name: "Aarav <Mehta>", code: "IBG-7K2QF9", date: "17 Dec 2026" }));
    expect(tile).toContain("Aarav &lt;Mehta&gt; · IBG-7K2QF9 · 17 Dec 2026");
    expect(tile.match(/<text /g)?.length).toBe(2);
    expect(tile).not.toContain("<Mehta>");
    expect(watermarkDate(new Date("2026-12-17T10:00:00Z"))).toBe("17 Dec 2026");
  });

  it("adds the school or tutor line for a seat, escaped", () => {
    const tile = decodeURIComponent(watermarkTile({ name: "Sam Lee", code: "IBG-7K2QF9", date: "17 Dec 2026", org: "Greenfield <School>, Grade 10" }));
    expect(tile).toContain("via Greenfield &lt;School&gt;, Grade 10");
    expect(tile.match(/<text /g)?.length).toBe(3);
    const own = decodeURIComponent(watermarkTile({ name: "Sam Lee", code: "IBG-7K2QF9", date: "17 Dec 2026", org: "  " }));
    expect(own).not.toContain("via");
  });
});
