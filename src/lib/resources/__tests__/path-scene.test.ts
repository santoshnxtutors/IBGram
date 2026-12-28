import { describe, expect, it } from "vitest";

import type { Spot } from "../concept-map";
import { pathLine, pathScene, TURN } from "../path-scene";

// Four floors, a full column of four, and long names: the crowded case.
const spots: Spot[] = [
  { id: "now", step: 0, floor: 0, lane: 0 },
  ...[-1.5, -0.5, 0.5, 1.5].map((lane, i) => ({ id: `next${i}`, step: 1, floor: 0, lane })),
  ...[-0.5, 0.5].map((lane, i) => ({ id: `need${i}`, step: -1, floor: -1, lane })),
  { id: "far", step: -2, floor: -1, lane: 0 },
  { id: "above", step: 0, floor: 2, lane: 0 },
  { id: "later", step: 2, floor: 3, lane: 0 },
];
const sizes = new Map(spots.map((s, i) => [s.id, { w: 120 + (i % 3) * 25, h: i % 2 ? 52 : 34 }]));
const scene = (turn: number, width = 960) => pathScene(spots, sizes, width, turn);

describe("The 3D concept path", () => {
  it.each([TURN.start, 0, TURN.most, -TURN.most])("keeps every name clear of the others and inside the picture, turned by %s", (turn) => {
    const { at, height, shelves } = scene(turn);
    for (const f of shelves) for (const p of f.top) expect(p.x >= 0 && p.x <= 960).toBe(true);
    const all = [...at.values()];
    all.forEach((a, i) => {
      expect(a.x - a.w / 2 >= 0 && a.x + a.w / 2 <= 960 && a.y - a.h / 2 >= 34 && a.foot.y <= height).toBe(true);
      for (const b of all.slice(i + 1)) expect(Math.abs(a.x - b.x) >= (a.w + b.w) / 2 || Math.abs(a.y - b.y) >= (a.h + b.h) / 2).toBe(true);
    });
  });

  it("stands each idea on its own floor, below everything on the floor above", () => {
    const { at, shelves } = scene(0);
    const edges = shelves.map((s) => ({ floor: s.floor, near: s.top[0].y, far: s.top[2].y, under: s.front[2].y }));
    for (const s of spots) {
      const own = edges.find((e) => e.floor === s.floor)!;
      const over = edges.find((e) => e.floor > s.floor);
      const p = at.get(s.id)!;
      expect(p.foot.y <= own.near && p.foot.y >= own.far).toBe(true);
      if (over) expect(p.y - p.h / 2).toBeGreaterThan(over.under);
    }
    expect(shelves.map((s) => s.floor)).toEqual([-1, 0, 2, 3]);
  });

  it("draws a line from the side that faces the next idea, and from the top when it goes up", () => {
    const a = { x: 100, y: 200, w: 80, h: 30, foot: { x: 100, y: 225 } };
    expect(pathLine(a, { ...a, x: 300, foot: { x: 300, y: 225 } }, false)).toMatch(/^M140\.0 200\.0C.* 254\.0 200\.0$/);
    expect(pathLine(a, { ...a, y: 60, foot: { x: 100, y: 85 } }, true)).toMatch(/^M100\.0 185\.0C.* 100\.0 91\.0$/);
  });
});
