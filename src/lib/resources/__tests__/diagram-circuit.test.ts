import { describe, expect, it } from "vitest";

import { diagramSpecErrors, renderDiagram } from "../diagram";
import { CIRCUIT_SYMBOLS } from "../diagram-circuit";
import { renderRich } from "../rich";
import { questionErrors, type ImportQuestion } from "../validate";

const circuit = (parts: unknown[], extra: object = {}) => ({ kind: "circuit", alt: "A circuit.", parts, ...extra });
const first = (parts: unknown[], extra: object = {}) => diagramSpecErrors(circuit(parts, extra))[0] ?? "";
const count = (svg: string, what: RegExp) => (svg.match(what) ?? []).length;

const parallel = circuit([
  { battery: [[0, 2], [3, 2]], label: "6.0 V", signs: true },
  { wire: [[0, 2], [0, 0]] },
  { wire: [[3, 2], [3, 0]] },
  { resistor: [[0, 1], [3, 1]], label: "R_1" },
  { lamp: [[0, 0], [3, 0]], label: "lamp" },
  { current: { at: [0.5, 1], to: "right", label: "I" } },
]);

describe("circuit", () => {
  it("draws a parallel circuit with its labels, a dot at each junction, and the same picture every time", () => {
    const svg = renderDiagram(parallel);
    expect(svg).toContain("6.0 ");
    expect(svg).toContain(">R</tspan>");
    expect(svg).toContain("lamp</text>");
    expect(count(svg, /r="2.8"/g)).toBe(2);
    expect(svg).not.toMatch(/NaN|Infinity|undefined/);
    expect(renderDiagram(parallel)).toBe(svg);
  });

  it("draws every symbol on a level and on an upright wire, either way round", () => {
    for (const symbol of CIRCUIT_SYMBOLS) {
      const pictures = [[[0, 0], [2, 0]], [[2, 0], [0, 0]], [[0, 0], [0, 2]], [[0, 2], [0, 0]]].map((ends) => renderDiagram(circuit([{ [symbol]: ends }])));
      for (const svg of pictures) expect(svg).not.toMatch(/NaN|Infinity|undefined/);
      expect(pictures[0]).not.toBe(pictures[2]);
    }
    // The first point is the + end of a cell, and the end a diode conducts from.
    for (const symbol of ["cell", "diode"]) {
      expect(renderDiagram(circuit([{ [symbol]: [[0, 0], [2, 0]] }]))).not.toBe(renderDiagram(circuit([{ [symbol]: [[2, 0], [0, 0]] }])));
    }
    expect(renderDiagram(circuit([{ switch: [[0, 0], [2, 0]] }]))).not.toBe(renderDiagram(circuit([{ switch: [[0, 0], [2, 0]], closed: true }])));
  });

  it("puts no dot on a corner or where wires only cross", () => {
    expect(renderDiagram(circuit([{ wire: [[0, 0], [2, 0], [2, 2]] }, { wire: [[0, 1], [3, 1]] }]))).not.toContain('r="2.8"');
    expect(renderDiagram(circuit([{ wire: [[0, 0], [2, 0]] }, { wire: [[1, 0], [1, 2]] }]))).toContain('r="2.8"');
  });

  it("writes meter letters and d.c. upright", () => {
    expect(renderDiagram(circuit([{ ammeter: [[0, 0], [2, 0]] }]))).toContain('stroke="none">A</text>');
    expect(renderDiagram(circuit([{ dcSupply: [[0, 0], [2, 0]], label: "d.c. supply" }]))).not.toContain("italic");
  });

  it("says what is wrong in a few words", () => {
    expect(first([])).toBe("parts: list at least one part");
    expect(first([{ bulb: [[0, 0], [1, 0]] }])).toMatch(/^part 1: unknown part \(use cell, battery/);
    expect(first([{ lamp: [[0, 0], [1, 0]], wire: [[0, 0], [1, 0]] }])).toBe("part 1: one of lamp, wire per part");
    expect(first([{ lamp: [[0, 0], [1, 1]] }])).toBe("part 1 (lamp): the two points must be on the same row or column");
    expect(first([{ lamp: [0, 0] }])).toBe("part 1 (lamp): lamp is [[x1, y1], [x2, y2]]: the two ends of its wire");
    expect(first([{ wire: [[0, 0], [1, 1]] }])).toBe("part 1 (wire): points 1 and 2 are not on the same row or column: add a corner point");
    expect(first([{ lamp: [[0, 0], [2, 0]], side: "left" }])).toBe('part 1 (lamp): side is "above" or "below" here');
    expect(first([{ lamp: [[0, 0], [2, 0]], closed: true }])).toBe('part 1 (lamp): unknown field "closed"');
    expect(first([{ resistor: [[0, 0], [2, 0]] }, { wire: [[1, 0], [3, 0]] }])).toBe("part 1 (resistor) and part 2 (wire) lie on top of each other");
    expect(first([{ resistor: [[0, 0], [2, 0]] }, { wire: [[1, 0], [1, 2]] }])).toBe("part 2 (wire) meets part 1 (resistor) in its middle: join it at an end point");
    expect(first([{ wire: [[0, 0], [20, 0]] }, { resistor: [[0, 1], [1, 1]] }])).toMatch(/^part 2 \(resistor\): the two points are too close for the symbol/);
    expect(first([{ lamp: [[0, 0], [2, 0]] }, { current: { at: [1, 0], to: "right" } }])).toBe("part 2 (current): the arrow is on the lamp: move it along the wire");
    expect(first([{ lamp: [[0, 0], [2, 0]] }, { current: { at: [0.3, 0], to: "up" } }])).toBe("part 2 (current): no vertical wire at [0.3, 0]");
    expect(first([{ lamp: [[0, 0], [2, 0]] }, { current: { at: [0.3, 0], to: "north" } }])).toBe('part 2 (current): to is "up", "down", "left" or "right"');
    expect(first([{ text: { at: [0, 0], value: "x" } }])).toBe("parts: add at least one wire or symbol");
    expect(first(Array.from({ length: 61 }, (_, i) => ({ wire: [[0, i], [1, i]] })))).toBe("more than 60 parts");
    expect(first([{ lamp: [[0, 0], [2, 0]], label: "$R$" }])).toMatch(/plain text/);
    expect(first([{ lamp: [[0, 0], [2, 0]] }], { alt: "" })).toBe("alt is empty");
    expect(first([{ lamp: [[0, 0], [2, 0]] }], { svg: "<svg/>" })).toBe('circuit: unknown field "svg"');
  });

  it("survives any JSON without throwing", () => {
    const junk = [null, 1, "x", [], {}, [[0, 0]], [[0, 0], [0, "a"]], { at: null }, { at: [0, 0], to: "toString" }];
    for (const key of [...CIRCUIT_SYMBOLS, "wire", "dot", "current", "text"]) for (const value of junk) {
      expect(diagramSpecErrors(circuit([{ [key]: value }], { width: "toString" })).length).toBeGreaterThan(0);
    }
  });

  it("escapes every label", () => {
    const evil = "<script>alert(1)</script>";
    const spec = circuit([{ lamp: [[0, 0], [2, 0]], label: evil }, { wire: [[2, 0], [4, 0]] }, { dot: [2, 0], label: evil }, { current: { at: [3, 0], to: "left", label: evil } }, { text: { at: [1, 1], value: evil } }], { alt: evil });
    expect(diagramSpecErrors(spec)).toEqual([]);
    expect(renderDiagram(spec)).not.toContain("<script");
    expect(count(renderDiagram(spec), /&lt;script&gt;/g)).toBe(5);
  });

  it("passes the question check used by the importer and the admin editor, and draws in the page", () => {
    const text = (spec: unknown) => `The circuit is shown.\n\n\`\`\`diagram\n${JSON.stringify(spec)}\n\`\`\``;
    const question = (spec: unknown): ImportQuestion => ({
      code: "DP-AI-GRA-L1-01",
      mode: "ladder",
      rung: 1,
      stem: text(spec),
      parts: [{ label: "a", kind: "self", marks: 1, criterion: "A", text: "State the reading.", solution: "Done.", scheme: ["A1 done"] } as never],
    });
    expect(questionErrors(question(parallel)).errors.filter((e) => e.includes("Diagram"))).toEqual([]);
    expect(questionErrors(question(circuit([]))).errors).toContain("DP-AI-GRA-L1-01: Diagram 1: parts: list at least one part");
    expect(renderRich(text(parallel))).toContain('<div class="rs-diagram rs-diagram-medium"><svg ');
  });
});
