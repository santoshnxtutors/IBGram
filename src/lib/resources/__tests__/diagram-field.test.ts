import { describe, expect, it } from "vitest";

import { diagramSpecErrors, renderDiagram } from "../diagram";
import { renderRich } from "../rich";

type Pt = [number, number];
const field = (source: string, extra: object = {}) => ({ kind: "field", alt: "Field lines.", source, ...extra });
const first = (source: string, extra: object = {}) => diagramSpecErrors(field(source, extra))[0] ?? "";
const draw = (source: string, extra: object = {}) => renderDiagram(field(source, extra));

/** Arrow heads: where the tip is and which way it points (screen axes: y goes down). */
function heads(svg: string): { tip: Pt; dir: Pt }[] {
  return [...svg.matchAll(/<path d="M([-\d.]+) ([-\d.]+)L([-\d.]+) ([-\d.]+)L([-\d.]+) ([-\d.]+)Z" stroke-width="1" fill="currentColor"/g)].map((m) => {
    const [tx, ty, ax, ay, bx, by] = m.slice(1).map(Number);
    return { tip: [tx, ty], dir: [tx - (ax + bx) / 2, ty - (ay + by) / 2] };
  });
}
/** Field lines as lists of points. */
const lines = (svg: string): Pt[][] =>
  [...svg.matchAll(/<path d="(M[^"ZACQ]*)" stroke-width="1.3"/g)].map((m) => [...m[1].matchAll(/[ML]([-\d.]+) ([-\d.]+)/g)].map((p): Pt => [Number(p[1]), Number(p[2])]));

const EVERY: [string, object][] = [
  ["magnet", {}],
  ["magnet", { poles: "SN", labels: ["X", "Y"], lines: 20, points: [{ at: [3, 1], label: "P" }] }],
  ["magnets", { poles: ["NS", "NS"] }],
  ["magnets", { poles: ["NS", "SN"], labels: false }],
  ["wire", { current: "in" }],
  ["wire", { current: "out", lines: 6 }],
  ["wire", { current: "up" }],
  ["wire", { current: "down" }],
  ["solenoid", { current: "up", turns: 4, lines: 7 }],
  ["solenoid", { current: "down", showPoles: true, lines: 2 }],
  ...["right", "left", "up", "down"].flatMap((direction): [string, object][] => [["uniform", { direction }], ["uniform", { direction, between: "poles" }], ["uniform", { direction, between: "plates" }]]),
  ["uniform", { direction: "in" }],
  ["uniform", { direction: "out" }],
];

describe("field", () => {
  it("draws every source the same way every time, without bad numbers, and small enough for a page", () => {
    for (const [source, extra] of EVERY) {
      const svg = draw(source, extra);
      expect(svg).not.toMatch(/NaN|Infinity|undefined/);
      expect(svg.length).toBeLessThan(40_000);
      expect(draw(source, extra)).toBe(svg);
    }
    expect(renderRich("```diagram\n" + JSON.stringify(field("magnet")) + "\n```")).toContain('<div class="rs-diagram rs-diagram-medium"><svg ');
  });

  it("points out of N and into S", () => {
    // N on the left: arrows left of the magnet point left (out of N), arrows right of it point left too (into S), arrows above point right.
    const arrows = heads(draw("magnet"));
    for (const { tip, dir } of arrows) {
      if (Math.abs(tip[1]) < 1) expect(dir[0]).toBeLessThan(0);
      else if (Math.abs(tip[0]) < 6) expect(dir[0]).toBeGreaterThan(0);
    }
    for (const { tip, dir } of heads(draw("magnet", { poles: "SN" }))) if (Math.abs(tip[1]) < 1) expect(dir[0]).toBeGreaterThan(0);
  });

  it("joins unlike poles across the gap, and keeps like poles apart", () => {
    const crossing = (poles: string[]) => lines(draw("magnets", { poles })).filter((l) => l.some((p) => p[0] < -1) && l.some((p) => p[0] > 1)).length;
    expect(crossing(["NS", "NS"])).toBeGreaterThan(2);
    expect(crossing(["NS", "SN"])).toBe(0);
    expect(crossing(["SN", "NS"])).toBe(0);
  });

  it("turns anticlockwise round a current out of the page, clockwise round one into it", () => {
    for (const [current, way] of [["out", -1], ["in", 1]] as const) for (const { tip, dir } of heads(draw("wire", { current }))) expect(Math.sign(dir[0])).toBe(tip[1] < 0 ? way : -way);
  });

  it("follows the right-hand grip rule round an upright wire and through a coil", () => {
    // The near side of each loop is the lower one: it goes to the right for a current up.
    for (const [current, way] of [["up", 1], ["down", -1]] as const) for (const { tip, dir } of heads(draw("wire", { current, labels: false }))) expect(Math.sign(dir[0])).toBe(tip[1] > 0 ? way : -way);
    // Current down on the near side: the field comes out of the right-hand end.
    const axis = (current: string) => heads(draw("solenoid", { current, labels: false })).filter((h) => Math.abs(h.tip[1]) < 1);
    expect(axis("down")).toHaveLength(2);
    for (const { dir } of axis("down")) expect(dir[0]).toBeGreaterThan(0);
    for (const { dir } of axis("up")) expect(dir[0]).toBeLessThan(0);
    const x = (svg: string, pole: string) => Number(new RegExp(`x="(-?[\\d.]+)"[^>]*>${pole}<`).exec(svg)?.[1]);
    expect(x(draw("solenoid", { current: "down", showPoles: true }), "N")).toBeGreaterThan(0);
    expect(x(draw("solenoid", { current: "up", showPoles: true }), "N")).toBeLessThan(0);
  });

  it("leaves out arrows and letters when asked", () => {
    for (const [source, extra] of EVERY) if (source !== "solenoid" && !("current" in extra)) expect(heads(draw(source, { ...extra, arrows: false }))).toHaveLength(0);
    expect(heads(draw("solenoid", { current: "up", arrows: false, labels: false }))).toHaveLength(0);
    expect(draw("magnet", { labels: false })).not.toContain("<text");
    expect(draw("magnet", { labels: ["X", "Y"] })).not.toMatch(/>[NS]<\/text>/);
    expect(draw("wire", { current: "out", labels: false })).not.toBe(draw("wire", { current: "out" }));
  });

  it("says what is wrong in a few words", () => {
    expect(first("coil")).toBe('source is one of "magnet", "magnets", "wire", "solenoid", "uniform"');
    expect(first("magnet", { poles: "NN" })).toBe('poles is "NS" or "SN": the left end, then the right end');
    expect(first("magnets")).toBe('poles is ["NS", "NS"] (attracting) or ["NS", "SN"] (repelling): each magnet from left to right');
    expect(first("wire")).toBe('current is "in", "out", "up" or "down"');
    expect(first("wire", { current: "in", poles: "NS" })).toBe('field (wire): unknown field "poles"');
    expect(first("wire", { current: "in", lines: 9 })).toBe("lines is a whole number from 2 to 6 here");
    expect(first("solenoid", { current: "in" })).toBe('current is "up" or "down"');
    expect(first("solenoid", { current: "up", turns: 40 })).toBe("turns is a whole number from 4 to 14");
    expect(first("uniform", { direction: "in", between: "poles" })).toBe("between is for a field across the page, not into or out of it");
    expect(first("magnet", { labels: ["X"] })).toBe('labels is true, false or two names like ["X", "Y"]');
    expect(first("magnet", { points: [{ at: [50, 0] }] })).toBe("point 1: outside the picture (x from -7 to 7, y from -5 to 5)");
    expect(first("magnet", { alt: undefined })).toBe("alt is required: describe the diagram in words");
  });

  it("survives any JSON without throwing", () => {
    for (const source of ["magnet", "magnets", "wire", "solenoid", "uniform", "toString"]) {
      for (const key of ["poles", "labels", "lines", "points", "current", "turns", "direction", "between", "arrows"]) {
        for (const junk of [null, 1.5, "x", [], {}, [null], [[1]], [{ at: null }]]) expect(Array.isArray(diagramSpecErrors(field(source, { [key]: junk })))).toBe(true);
      }
    }
  });

  it("escapes every label", () => {
    const svg = renderDiagram(field("magnet", { alt: "<script>", labels: ["<b>", "<i>"], points: [{ at: [0, 2], label: "<img src=x>" }] }));
    expect(svg).not.toMatch(/<script|<b>|<i>|<img/);
    expect(svg.match(/&lt;/g)).toHaveLength(4);
  });
});
