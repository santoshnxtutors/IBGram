import { describe, expect, it } from "vitest";

import { SCENES } from "@/lib/resources/deep-pages";

import { SCENE } from "../suite/scenes";
import { Board, rollA, rollB, spinH, type Vec } from "../suite/scenes/board";
import { angleAt, B, BASKETS, cAngle, cAt, onTable, point, reach, unitsAway } from "../suite/scenes/planes";

const n: Vec = [1, 2, 2];
const dot = (p: Vec, q: Vec) => p.reduce((s, v, i) => s + v * q[i], 0);
const cross = ([a, b, c]: Vec, [d, e, f]: Vec) => [b * f - c * e, c * d - a * f, a * e - b * d];
const long = (v: Vec) => Math.hypot(...v);
const close = (a: Vec, b: Vec) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 9));
/** The board's frame is left-handed (b runs towards the reader): this is the same direction in a right-handed one. */
const real = ([a, b, h]: Vec): Vec => [a, -b, h];

describe("the plane x + 2y + 2z = 6 is the same plane in every picture", () => {
  const [b, c]: Vec[] = [[2, -1, 0], [0, 1, -1]];

  it("draws the two directions in true length and angle, with b × c on the side of the pencil", () => {
    expect(long(B)).toBeCloseTo(long(b), 9);
    expect(long(cAt(cAngle))).toBeCloseTo(long(c), 9);
    expect(dot(B, cAt(cAngle))).toBeCloseTo(dot(b, c), 9);
    expect(cross(b, c)).toEqual([...n]);
    expect(cross(real(B), real(cAt(cAngle)))[2]).toBeCloseTo(long(n), 9);
  });

  it("keeps every point of a walk in the plane", () => {
    for (let l = -2; l <= 2; l += 0.5) for (let m = -2; m <= 2; m += 0.5) expect(dot(n, reach(l, m))).toBeCloseTo(6, 9);
    expect(reach(0, 0)).toEqual([2, 1, 1]);
    close(reach(1, 1), [4, 1, 0]);
  });

  it("turns an arrow on the table in true steps, the same way round as the picture", () => {
    for (let t = 0; t < 360; t += 15) {
      const v = onTable((t * Math.PI) / 180);
      expect(dot(n, v)).toBeCloseTo(0, 9);
      expect(long(v)).toBeCloseTo(2, 9);
    }
    // On the board 90° more is one quarter towards the reader: clockwise from above, so against n.
    close(cross(onTable(0), onTable(Math.PI / 2)), n.map((x) => (-4 * x) / 3));
  });

  it("finds all the baskets that cost 6, and no other", () => {
    expect(BASKETS).toHaveLength(10);
    for (const p of BASKETS) expect(dot(n, p)).toBe(6);
    expect(new Set(BASKETS.map(String)).size).toBe(10);
  });

  it("measures angle and distance", () => {
    expect(angleAt(0)).toBeCloseTo(Math.PI / 2, 9);
    expect([unitsAway(21), unitsAway(5), unitsAway(0), unitsAway(9), unitsAway(8), unitsAway(7.5)]).toEqual(["5 units", "⅓ of a unit", "2 units", "1 unit", "⅔ of a unit", "about 0.5 units"]);
    expect(point([2, -1, -0])).toBe("(2, −1, 0)");
  });
});

describe("the pictures", () => {
  it("turns a shape without changing it", () => {
    for (const turn of [rollA(0.7), rollB(-0.4), spinH(2)]) {
      expect(long(turn([1, 2, 3]))).toBeCloseTo(long([1, 2, 3]), 9);
      expect(dot(turn([1, 0, 2]), turn([0, 3, 1]))).toBeCloseTo(2, 9);
    }
  });

  it("puts right, near and up where the reader expects them", () => {
    const g = new Board({ yaw: 0 });
    const [x, y] = g.at([0, 0, 0]);
    expect(g.at([1, 0, 0])[0]).toBeGreaterThan(x);
    expect(g.at([0, 1, 0])[1]).toBeGreaterThan(y);
    expect(g.at([0, 0, 1])[1]).toBeLessThan(y);
  });

  it("has one for every name", () => expect(Object.keys(SCENE).sort()).toEqual([...SCENES].sort()));
});

describe("what a picture finds", () => {
  it("walks at most one step of each kind, and home again", () => {
    const { act } = SCENE["plane-walk"];
    const once = act!({ l: 0, m: 0 }, "+b")!;
    expect(once).toEqual({ l: 1, m: 0 });
    expect(act!(once, "+b")).toBeNull();
    expect(act!(once, "-c")).toEqual({ l: 1, m: -1 });
    expect(act!(once, "home")).toEqual({ l: 0, m: 0 });
    expect(act!({ l: 0, m: 0 }, "home")).toBeNull();
  });

  it("counts a basket once, and shows the triangle after four", () => {
    const shop = SCENE["plane-shop"];
    const s = (x: number, y: number, z: number, all = 0) => ({ x, y, z, all });
    const seen = [s(6, 0, 0), s(4, 1, 0), s(4, 1, 0), s(4, 0, 1), s(1, 0, 0)];
    expect(shop.values!(seen.at(-1)!, seen)).toMatchObject({ cost: "1", left: "5", found: "3", total: "10" });
    expect(shop.found!(seen)).toBe(false);
    expect(shop.found!([...seen, s(2, 2, 0)])).toBe(true);
    expect(shop.values!(s(1, 0, 0, 1), [s(1, 0, 0, 1)]).found).toBe("10");
  });

  it("knows a slide from a tilt", () => {
    const say = (d: number, a: number) => SCENE["plane-change"].say!({ d, a }, []);
    expect([say(6, 1), say(4, 1), say(6, 2), say(4, 2)]).toEqual(["same", "slide", "tilt", "both"]);
  });

  it("has no product when three points stand on one line", () => {
    expect(SCENE["plane-row"].values!({ t: 0 }, []).length).toBe("8");
    expect(SCENE["plane-row"].values!({ t: 10 }, []).length).toBe("0");
    expect(SCENE["plane-row"].say!({ t: 10 }, [])).toBe("many");
  });

  it("stops the lift at our floor only for a point of the plane", () => {
    const say = (x: number, y: number, z: number) => SCENE["plane-lift"].say!({ x, y, z }, []);
    expect([say(6, 1, -1), say(3, 4, 5), say(1, 1, 1), say(20, 20, 20), say(-5, -5, -5)]).toEqual(["ours", "above", "below", "high", "low"]);
  });
});
