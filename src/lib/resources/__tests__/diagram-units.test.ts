import { describe, expect, it } from "vitest";

import { renderDiagram } from "../diagram";

/** The letters set in italics in one label (upright runs are plain text, not tspans). */
function italics(svg: string, label: string): string[] {
  const text = [...svg.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map((m) => m[1]).find((t) => t.replace(/<[^>]+>/g, "") === label);
  if (text === undefined) throw new Error(`no label ${label}`);
  return [...text.matchAll(/<tspan[^>]*italic[^>]*>([^<]*)<\/tspan>/g)].map((m) => m[1]);
}

const plane = (xLabel: string, yLabel: string, value: string) =>
  renderDiagram({ kind: "plane", alt: "test", xRange: [0, 10], yRange: [0, 10], xLabel, yLabel, elements: [{ text: { at: [5, 5], value } }] });

describe("units in diagram labels", () => {
  it("keeps single-letter units upright", () => {
    const svg = plane("time / s", "temperature / °C", "1.8 m");
    expect(italics(svg, "time / s")).toEqual([]);
    expect(italics(svg, "temperature / °C")).toEqual([]);
    expect(italics(svg, "1.8 m")).toEqual([]);
  });

  it("still sets variables in italics", () => {
    const svg = plane("x", "f(x)", "time (s)");
    expect(italics(svg, "x")).toEqual(["x"]);
    expect(italics(svg, "f(x)")).toEqual(["f", "x"]);
    expect(italics(svg, "time (s)")).toEqual([]);
  });
});
