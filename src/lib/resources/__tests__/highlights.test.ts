import { describe, expect, it } from "vitest";

import { cleanHighlights, type Highlight, HIGHLIGHTS_MAX, paint, wipe } from "../highlights";

const h = (from: number, to: number, hue: Highlight["hue"] = "key", block = "stem"): Highlight => ({ block, from, to, of: 100, hue });

describe("highlights", () => {
  it("keeps only real places, and a sensible number of them", () => {
    expect(cleanHighlights([h(0, 5), h(5, 5), h(-1, 4), h(90, 101), { ...h(0, 4), hue: "red" }, { ...h(0, 4), block: "" }, null, { ...h(1, 2), text: "paid words" }])).toEqual([h(0, 5), h(1, 2)]);
    expect(cleanHighlights("x")).toEqual([]);
    expect(cleanHighlights(Array.from({ length: 60 }, (_, i) => h(i, i + 1)))).toHaveLength(HIGHLIGHTS_MAX);
  });

  it("paints over another colour, joins its own, and leaves other parts alone", () => {
    expect(paint([h(0, 20)], h(5, 10, "care"))).toEqual([h(0, 5), h(10, 20), h(5, 10, "care")]);
    expect(paint([h(0, 5), h(10, 15)], h(4, 10))).toEqual([h(0, 15)]);
    expect(paint([h(0, 5, "key", "a")], h(0, 5))).toEqual([h(0, 5, "key", "a"), h(0, 5)]);
  });

  it("wipes only what it covers", () => {
    expect(wipe([h(0, 10), h(20, 30)], h(5, 20))).toEqual([h(0, 5), h(20, 30)]);
    expect(wipe([h(0, 10)], h(0, 10))).toEqual([]);
  });
});
