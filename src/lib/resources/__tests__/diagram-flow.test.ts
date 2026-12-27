import { describe, expect, it } from "vitest";

import { diagramSpecErrors, renderDiagram } from "../diagram";
import { renderRich } from "../rich";

const input = { label: "electrical energy", value: 100 };
const lamp = [
  { label: "light", value: 10 },
  { label: "thermal", value: 90, show: "?" },
];
const flow = (outputs: unknown, extra: object = {}) => ({ kind: "flow", alt: "Energy flow.", unit: "J", input, outputs, ...extra });
const first = (outputs: unknown, extra: object = {}) => diagramSpecErrors(flow(outputs, extra))[0] ?? "";

describe("flow", () => {
  it("draws the values, and hides the one the question asks for", () => {
    const svg = renderDiagram(flow(lamp));
    expect(svg).toContain(">10 J</text>");
    expect(svg).toContain(">100 J</text>");
    expect(svg).toContain(">?</text>");
    expect(svg).not.toContain("90 J");
    expect(svg).not.toMatch(/NaN|Infinity|undefined/);
    expect(renderDiagram(flow(lamp))).toBe(svg);
    expect(renderDiagram(flow([{ ...lamp[0], show: false }, lamp[1]]))).not.toContain("10 J");
    expect(renderRich("```diagram\n" + JSON.stringify(flow(lamp)) + "\n```")).toContain('<div class="rs-diagram rs-diagram-medium"><svg ');
  });

  it("makes each arrow as wide as its share of the input", () => {
    // The straight arrow is the first output: its two long edges are at V0 and V<width>.
    const band = (value: number) => {
      const d = /<path d="(M0 [^"]*)"/.exec(renderDiagram(flow([{ value }, { value: 100 - value }])))?.[1] ?? "";
      const whole = Number(/^M0 ([\d.]+)V0/.exec(d)?.[1]);
      const edge = Number(/L[\d.]+ [\d.]+L[\d.]+ [\d.]+V([\d.]+)/.exec(d)?.[1]);
      return edge / whole;
    };
    for (const value of [10, 25, 50, 80]) expect(band(value)).toBeCloseTo(value / 100, 2);
  });

  it("puts band edges on the squares of a grid", () => {
    const svg = renderDiagram(flow([{ value: 70 }, { value: 30 }], { grid: 10 }));
    const grid = /<path d="([^"]*)" stroke-width="1" stroke-opacity="0.2"/.exec(svg)?.[1] ?? "";
    const rows = new Set([...grid.matchAll(/M0 (-?[\d.]+)H/g)].map((m) => Number(m[1])));
    const whole = Number(/<path d="M0 ([\d.]+)V0/.exec(svg)?.[1]);
    for (const y of [0, whole * 0.7, whole]) expect([...rows].some((r) => Math.abs(r - y) < 0.05)).toBe(true);
  });

  it("says what is wrong in a few words", () => {
    expect(first([])).toBe("outputs: list at least one output");
    expect(first([{ value: 10 }, { value: 80 }])).toBe('the outputs add up to 90, not 100: list every output, and hide a value with "show": "?"');
    expect(first([{ value: "?" }])).toBe('output 1: value is a positive number (use "show": "?" to hide it)');
    expect(first([{ value: 100, turn: "down" }])).toBe("output 1 goes straight on: turn is for the others");
    expect(first([{ value: 50 }, { value: 50, turn: "left" }])).toBe('output 2: turn is "down" or "up"');
    expect(first([{ value: 99 }, { value: 1 }])).toBe("output 2 is under 2% of the input: too thin to draw");
    expect(first([{ value: 100 }], { input: undefined })).toBe('input: write {"label": "electrical energy", "value": 100}');
    expect(first([{ value: 100 }], { grid: 1 })).toBe("grid: the input must be 2–25 squares wide");
    expect(first([{ value: 100, show: "" }])).toBe("output 1 show is empty");
    expect(first(Array.from({ length: 9 }, () => ({ value: 1 })))).toBe("more than 8 outputs");
    expect(first([{ value: 100, colour: "red" }])).toBe('output 1: unknown field "colour"');
    expect(first(lamp, { alt: " " })).toBe("alt is empty");
  });

  it("survives any JSON without throwing", () => {
    for (const junk of [null, 1, "x", {}, [null], [[]], [{}], [{ value: null }], [{ value: -1 }], [{ value: 1e9 }]]) {
      expect(diagramSpecErrors(flow(junk)).length).toBeGreaterThan(0);
      expect(diagramSpecErrors(flow(lamp, { input: junk })).length).toBeGreaterThan(0);
    }
  });

  it("escapes every label", () => {
    const evil = "<b onclick=x>";
    const svg = renderDiagram(flow([{ label: evil, value: 100, show: "<i>" }], { alt: evil, unit: "<u>", input: { label: evil, value: 100 } }));
    expect(svg).not.toMatch(/<b|<i>|<u>/);
    expect(svg).toContain("&lt;b");
  });
});
