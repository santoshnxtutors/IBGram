import { describe, expect, it } from "vitest";

import { arg, cMul, mod, powers, roots, sayC } from "../argand";
import { slidable, spell } from "../letters";
import { behind, facts, lineInBox, look, meets, planeInBox, readThing, size, surfaceInBox, type Thing, VIEWS } from "../space";

const thing = (t: string, v: Record<string, number> = {}): Thing => {
  const r = readThing(t, v);
  if (!r || "error" in r) throw new Error(`${t}: ${r?.error}`);
  return r.thing;
};
const says = (...rows: string[]) => facts(rows.map((t, i) => ({ n: i + 1, thing: thing(t) })));

describe("typed letters", () => {
  it("reads each letter as its own quantity and keeps known words", () => {
    expect(spell("2xy + ksin(x)")).toBe("2x*y + k*sin(x)");
    expect(spell("sinx")).toBe("sin(x)");
    expect(slidable(spell("ax^2 + b e^x + pi"), "x")).toEqual(["a", "b"]);
  });
});

describe("space: reading", () => {
  it("knows a point, a vector, a line, a plane and a surface", () => {
    expect(thing("A = (1, -2, 3)")).toEqual({ kind: "point", name: "A", at: [1, -2, 3] });
    expect(thing("[1, 2, 2] from (0, 1, 0)")).toEqual({ kind: "vector", name: "", by: [1, 2, 2], from: [0, 1, 0] });
    expect(thing("r = (1, 0, 2) + t(1, 1, 0)")).toEqual({ kind: "line", name: "r", at: [1, 0, 2], by: [1, 1, 0] });
    expect(thing("2x + y - z = 4")).toMatchObject({ kind: "plane", n: [2, 1, -1], d: 4 });
    expect(thing("z = 2x - 1")).toMatchObject({ kind: "plane", d: -1, n: [-2, 0, 1] });
    const s = thing("z = x^2 - xy");
    expect(s.kind === "surface" && s.f(3, 2)).toBe(3);
  });

  it("lets any other letter be slid", () => {
    expect(readThing("ax + y = k", { a: 3, k: 6 })).toMatchObject({ letters: ["a", "k"], thing: { n: [3, 1, 0], d: 6 } });
    expect(readThing("(1, a, 0) + t(1, 0, b)", { a: 2, b: 5 })).toMatchObject({ letters: ["a", "b"], thing: { at: [1, 2, 0], by: [1, 0, 5] } });
  });

  it("says what to type when it cannot read a row, and ignores an empty one", () => {
    for (const t of ["hello", "(1, 2)", "x^2 + y^2 + z^2 = 9", "(0,0,0) + t(0,0,0)", "3 = 3", "z = ", "z = x +* y"]) expect(readThing(t, {}), t).toHaveProperty("error");
    expect(readThing("  ", {})).toBeNull();
  });
});

describe("space: seeing", () => {
  const near = (v: number[], w: number[]) => v.forEach((n, i) => expect(n).toBeCloseTo(w[i], 9));
  it("shows x across and y up from the top, and z up from the front and the side", () => {
    near(look(VIEWS.Top)([2, 3, 5]).slice(0, 2), [2, 3]);
    near(look(VIEWS.Bottom)([2, 3, 5]).slice(0, 2), [2, -3]);
    near(look(VIEWS.Front)([2, 3, 5]).slice(0, 2), [2, 5]);
    near(look(VIEWS.Side)([2, 3, 5]).slice(0, 2), [3, 5]);
    expect(size(look({ turn: 77, lift: -31 })([2, 3, 5]))).toBeCloseTo(Math.sqrt(38), 9);
  });

  it("keeps lines, planes and surfaces inside the box", () => {
    expect(lineInBox([0, 0, 0], [1, 1, 1], 5)).toEqual([[-5, -5, -5], [5, 5, 5]]);
    expect(lineInBox([0, 9, 0], [1, 0, 0], 5)).toBeNull();
    expect(planeInBox([0, 0, 1], 2, 5)).toHaveLength(4);
    expect(planeInBox([1, 1, 1], 0, 5)).toHaveLength(6);
    expect(planeInBox([0, 0, 1], 9, 5)).toEqual([]);
    const bowl = surfaceInBox((x, y) => x * x + y * y, 5);
    expect(bowl.length).toBeGreaterThan(100);
    expect(bowl.flat().every((p) => p[2] <= 5 + 1e-9)).toBe(true);
    expect(surfaceInBox((x) => Math.sqrt(x), 5).flat().every((p) => p[0] >= 0)).toBe(true);
  });
});

describe("space: what the picture says", () => {
  it("tells crossing, parallel and skew lines apart", () => {
    expect(says("(1,0,0) + t(1,1,0)", "(0,1,0) + s(1,0,0)")).toEqual(["1 and 2: they meet at (2, 1, 0)."]);
    expect(says("(0,0,0) + t(1,0,0)", "(0,3,4) + s(2,0,0)")[0]).toContain("parallel, 5 apart");
    expect(says("(0,0,0) + t(1,0,0)", "(0,0,2) + s(0,1,0)")[0]).toContain("skew");
    expect(says("(0,0,0) + t(1,1,0)", "(2,2,0) + s(3,3,0)")[0]).toContain("the same line");
  });

  it("finds where a line meets a plane, distances, and angles", () => {
    expect(says("(0,0,0) + t(0,0,1)", "x + y + z = 3")[0]).toBe("1 and 2: they meet at (0, 0, 3), at an angle of 35.3°.");
    expect(says("(0,0,1) + t(1,0,0)", "z = 1")[0]).toContain("lies in the plane");
    expect(says("(1, 2, 3)", "2x + 2y + z = 0")[0]).toContain("distance is 3");
    expect(says("[1,2,2]", "[2,-2,1]")[0]).toContain("scalar product 0, angle 90°, vector product (6, 3, −6)");
    expect(says("x = 1", "x = 4")[0]).toContain("parallel");
    expect(says("x + y = 1", "2x + 2y = 2")[0]).toContain("same plane");
    expect(says("x + y = 1", "-x - y = 1")[0]).toContain("parallel");
  });

  it("solves three planes, and says when there is no single point", () => {
    expect(says("x + y + z = 6", "x - y = -1", "z = 3").at(-1)).toContain("(1, 2, 3)");
    expect(says("x + y = 1", "y + z = 1", "x + 2y + z = 5").at(-1)).toContain("do not meet at one single point");
  });
});

describe("complex numbers", () => {
  it("multiplies by turning and stretching", () => {
    const w = cMul([1, 1], [0, 2]);
    expect(w).toEqual([-2, 2]);
    expect([mod(w), arg(w)]).toEqual([mod([1, 1]) * 2, 135]);
    expect(powers([0, 1], 4).map(sayC)).toEqual(["i", "−1", "−i", "1"]);
  });
  it("finds every root", () => {
    const r = roots([-8, 0], 3);
    expect(r.map(sayC)).toEqual(["1 + 1.73i", "−2", "1 − 1.73i"]);
    for (const z of r) expect(powers(z, 3)[2][0]).toBeCloseTo(-8, 9);
  });
});

describe("what to mark in the picture", () => {
  const thing = (text: string) => {
    const r = readThing(text, {});
    if (!r || !("thing" in r)) throw new Error(text);
    return r.thing;
  };
  const near = (p: number[], q: number[]) => p.forEach((v, i) => expect(v).toBeCloseTo(q[i], 9));
  it("finds the point, the common line and the shortest gap", () => {
    near(meets([thing("(1, 0, 2) + t(1, 2, -1)"), thing("x + y + 2z = 4")]).points[0], [0, -2, 3]);
    const { lines, points } = meets([thing("x + y + z = 3"), thing("x - y = 0"), thing("z = 1")]);
    near(points[0], [1, 1, 1]);
    expect(lines).toHaveLength(3);
    for (const { at, by } of lines.slice(0, 1)) for (const t of [0, 1, -2]) {
      const p = [0, 1, 2].map((i) => at[i] + t * by[i]);
      expect(p[0] + p[1] + p[2]).toBeCloseTo(3, 9);
      expect(p[0] - p[1]).toBeCloseTo(0, 9);
    }
    const [[p, q]] = meets([thing("(0, 0, -2) + t(1, 1, 0)"), thing("(0, 1, 2) + s(1, -1, 0)")]).gaps;
    near(p, [0.5, 0.5, -2]);
    near(q, [0.5, 0.5, 2]);
    near(meets([thing("(1, 2, 5)"), thing("z = 1")]).gaps[0][1], [1, 2, 1]);
    near(meets([thing("(1, 2, 5)"), thing("(0, 0, 0) + t(0, 0, 1)")]).gaps[0][1], [0, 0, 5]);
    expect(meets([thing("z = 1"), thing("z = 3")])).toEqual({ points: [], lines: [], gaps: [] });
    expect(meets([thing("(0, 0, 0) + t(1, 0, 0)"), thing("(0, 1, 0) + t(2, 0, 0)")]).gaps).toEqual([]);
  });
  it("knows what is behind a plane", () => {
    const floor = [{ n: [0, 0, 1] as [number, number, number], d: 0 }];
    expect(behind([0, 0, -1], floor, [0, 0, 1], 5)).toBe(true);
    expect(behind([0, 0, 1], floor, [0, 0, 1], 5)).toBe(false);
    expect(behind([9, 0, -1], floor, [0, 0, 1], 5)).toBe(false);
  });
});
