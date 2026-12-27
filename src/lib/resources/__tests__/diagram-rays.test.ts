import { describe, expect, it } from "vitest";

import { diagramSpecErrors, renderDiagram } from "../diagram";
import { renderRich } from "../rich";

const rays = (elements: unknown[], extra: object = {}) => ({ kind: "rays", alt: "A ray diagram.", elements, ...extra });
const first = (elements: unknown[], extra: object = {}) => diagramSpecErrors(rays(elements, extra))[0] ?? "";
const draw = (elements: unknown[], extra: object = {}) => renderDiagram(rays(elements, extra));
const count = (svg: string, what: RegExp) => (svg.match(what) ?? []).length;
const HEADS = /<path d="M[^"]*Z" stroke-width="1" fill="currentColor"/g;

const EVERY = [
  { ray: [[-3, 2], [0, 0], [3, 2]], labels: ["in", "out"] },
  { ray: [[0, 0], [2, -2]], dashed: true, label: "virtual" },
  { mirror: [[-4, 0], [4, 0]], back: "below", label: "mirror" },
  { lens: { at: [0, 0], type: "converging", height: 4, label: "lens" } },
  { lens: { at: [2, 0], type: "diverging", height: 4, style: "arrows" } },
  { axis: [[-5, 0], [5, 0]], label: "principal axis" },
  { point: [2, 0], label: "F", pos: "s" },
  { block: [[-3, -2], [3, 0]], label: "glass" },
  { block: [[0, 0], [2, 1], [1, 3], [-1, 2]] },
  { prism: [[0, 0], [4, 0], [2, 3]], label: "prism" },
  { boundary: [[-4, 1], [4, 1]], labels: ["air", "water"] },
  { normal: [[0, -2], [0, 2]], label: "normal" },
  { angle: { at: [0, 0], from: [0, 2], to: [3, 2], label: "θ" } },
  { object: [[-4, 0], [-4, 2]], label: "object" },
  { image: [[4, 0], [4, -1]], label: "image", dashed: true },
  { wavefronts: [[[0, 0], [0, 2]], [[1, 0], [1, 2]]] },
  { wavefronts: { from: [-4, 0], to: [-1, 0], count: 4, length: 3 } },
  { wavefronts: { at: [0, 0], r: [1, 2], from: -60, to: 60 } },
  { wavefronts: { at: [0, 0], r: [1, 2] } },
  { wall: [[0, 1], [0, 3]], label: "barrier" },
  { distance: [[0, 0], [2, 0]], label: "λ" },
  { text: { at: [0, 3], value: "air" } },
];

describe("rays", () => {
  it("draws every element, alone and together, the same way every time", () => {
    for (const el of EVERY) expect(draw([el])).not.toMatch(/NaN|Infinity|undefined/);
    const svg = draw(EVERY);
    expect(draw(EVERY)).toBe(svg);
    for (const text of ["mirror", "lens", "glass", "normal", "object", "image", "barrier", "principal axis"]) expect(svg).toContain(`>${text}</text>`);
    expect(renderRich("```diagram\n" + JSON.stringify(rays(EVERY)) + "\n```")).toContain('<div class="rs-diagram rs-diagram-medium"><svg ');
  });

  it("puts one arrow on each straight part of a ray, and none on a dashed one", () => {
    const line = [[0, 0], [3, 0], [3, 3]];
    expect(count(draw([{ ray: line }]), HEADS)).toBe(2);
    expect(count(draw([{ ray: line, arrows: false }]), HEADS)).toBe(0);
    expect(count(draw([{ ray: line, dashed: true }]), HEADS)).toBe(0);
    expect(count(draw([{ ray: line, dashed: true, arrows: true }]), HEADS)).toBe(2);
    expect(draw([{ ray: line, dashed: true }])).toContain("stroke-dasharray");
    // An arrow keeps off a focal point.
    const lone = { ray: [[0, 0], [8, 0]] };
    const head = (elements: unknown[]) => /<path d="M([\d.]+) [^"]*Z" stroke-width="1" fill="currentColor"/.exec(draw(elements))?.[1];
    expect(head([lone, { point: [4.4, 0] }])).not.toBe(head([lone, { point: [1, 0] }]));
  });

  it("puts the first medium above a boundary and the second below, whichever way it is written", () => {
    for (const boundary of [[[-4, 0], [4, 0]], [[4, 0], [-4, 0]]]) {
      const svg = draw([{ boundary, labels: ["air", "water"] }]);
      const y = (word: string) => Number(new RegExp(`y="(-?[\\d.]+)"[^>]*>${word}<`).exec(svg)?.[1]);
      expect(y("air")).toBeLessThan(y("water"));
    }
  });

  it("leaves room to draw in when a range is given, and squares the grid", () => {
    const wide = draw([{ object: [[0, 0], [0, 1]] }], { xRange: [-10, 10], yRange: [-3, 3], grid: 1 });
    expect(count(/<path d="([^"]*)"/.exec(wide)?.[1] ?? "", /V/g)).toBe(21);
    expect(count(/<path d="([^"]*)"/.exec(wide)?.[1] ?? "", /H/g)).toBe(7);
  });

  it("says what is wrong in a few words", () => {
    expect(first([])).toBe("elements: list at least one element");
    expect(first([{ beam: [] }])).toMatch(/^element 1: unknown element \(use ray, mirror, lens/);
    expect(first([{ ray: [[0, 0]] }])).toBe("element 1 (ray): ray is 2–12 points [[x, y], …] in the order the light travels");
    expect(first([{ ray: [[0, 0], [0, 0]] }])).toBe("element 1 (ray): two points next to each other are the same");
    expect(first([{ ray: [[0, 0], [1, 0]], labels: ["a", "b"] }])).toBe('element 1 (ray): labels is a list of up to 1 labels ("" to skip one)');
    expect(first([{ mirror: [[0, 0], [0, 2]], back: "above" }])).toBe('element 1 (mirror): back is "left" or "right" here');
    expect(first([{ mirror: [[0, 0], [0, 0]] }])).toBe("element 1 (mirror): mirror is [[x1, y1], [x2, y2]]: two different points");
    expect(first([{ lens: { at: [0, 0], type: "convex", height: 2 } }])).toBe('element 1 (lens): type is "converging" or "diverging"');
    expect(first([{ block: [[0, 0], [0, 2]] }])).toBe("element 1 (block): the two corners must be opposite: different x and different y");
    expect(first([{ prism: [[0, 0], [0, 2]] }])).toBe("element 1 (prism): prism is three corners [[x, y], [x, y], [x, y]]");
    expect(first([{ wavefronts: { at: [0, 0], r: [1], from: 10 } }])).toBe("element 1 (wavefronts): give both from and to (degrees), or neither for full circles");
    expect(first([{ wavefronts: { from: [0, 0], to: [1, 0], count: 99, length: 1 } }])).toBe("element 1 (wavefronts): count is a whole number from 2 to 30");
    expect(first([{ ray: [[0, 0], [100, 0]] }], { grid: true })).toBe("grid squares are too small: more than 60 across");
    expect(first(Array.from({ length: 81 }, () => ({ point: [0, 0] })))).toBe("more than 80 elements");
    expect(first([{ point: [0, 0] }], { html: "x" })).toBe('rays: unknown field "html"');
    expect(first([{ point: [0, 0] }], { alt: undefined })).toBe("alt is required: describe the diagram in words");
  });

  it("survives any JSON without throwing", () => {
    const junk = [null, 1, "x", [], {}, [[0, 0]], [[0, 0], [0, "a"]], { at: null }, { at: [0, 0] }, [null, null], [[1, 1], [1, 1]]];
    for (const el of EVERY) {
      const key = Object.keys(el)[0];
      for (const value of junk) expect(Array.isArray(diagramSpecErrors(rays([{ [key]: value }], { grid: true })))).toBe(true);
    }
  });

  it("escapes every label", () => {
    const evil = "<img src=x>";
    const spec = rays([{ ray: [[0, 0], [3, 0]], label: evil }, { mirror: [[3, -1], [3, 1]], label: evil }, { boundary: [[0, 2], [3, 2]], labels: [evil, evil] }, { text: { at: [1, 1], value: evil } }], { alt: evil });
    expect(diagramSpecErrors(spec)).toEqual([]);
    expect(renderDiagram(spec)).not.toContain("<img");
    expect(count(renderDiagram(spec), /&lt;img/g)).toBe(6);
  });
});
