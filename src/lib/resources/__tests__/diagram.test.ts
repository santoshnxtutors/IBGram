import { describe, expect, it } from "vitest";

import { diagramErrors, diagramSpecErrors, readDiagram, renderDiagram, replaceDiagrams } from "../diagram";
import { plainText, renderRich, texErrors } from "../rich";
import { questionErrors, type ImportQuestion } from "../validate";

const block = (spec: unknown) => "```diagram\n" + JSON.stringify(spec, null, 2) + "\n```";

/** Every number in the SVG's attributes is finite (no NaN, no Infinity). */
function numbersFinite(svg: string): boolean {
  return !/NaN|Infinity/.test(svg) && [...svg.matchAll(/="(-?[\d.]+(?: -?[\d.]+)*)"/g)].every((m) => m[1].split(" ").every((v) => Number.isFinite(Number(v))));
}

const network = {
  kind: "network",
  alt: "Weighted network A to D",
  vertices: [
    { id: "A", x: 0, y: 2 },
    { id: "B", x: 2, y: 3 },
    { id: "C", x: 4, y: 2 },
    { id: "D", x: 2, y: 0 },
  ],
  edges: [["A", "B", 7], ["B", "C", 8], { from: "A", to: "D", weight: 5 }, ["C", "D", 11], ["B", "D", 4.5]],
  highlight: ["A-B"],
};

const sine = {
  kind: "plane",
  alt: "Graph of y = 2 sin x + 1",
  xRange: [-0.5, 6.8],
  yRange: [-1.5, 3.5],
  ticks: { x: "pi/2", y: 1 },
  elements: [{ shade: { fn: "2sin(x)+1", from: 0, to: 3.14159 } }, { fn: "y = 2sin(x)+1", label: "y = 2sin x + 1" }],
};

const triangle = {
  kind: "plane",
  axes: false,
  alt: "Right-angled triangle ABC",
  elements: [
    { polygon: [[0, 0], [0, 5], [12, 0]], labels: ["B", "A", "C"], sides: ["5 cm", "", "12 cm"] },
    { angle: { at: [0, 0], from: [0, 5], to: [12, 0], right: true } },
    { angle: { at: [12, 0], from: [0, 0], to: [0, 5], label: "θ" } },
  ],
};

const tree = {
  kind: "tree",
  alt: "Two picks without replacement",
  outcomes: true,
  branches: [
    { label: "R", p: "3/8", children: [{ label: "R", p: "2/7" }, { label: "B", p: "5/7" }] },
    { label: "B", p: 0.625, children: [{ label: "R", p: "3/7" }, { label: "B", p: "4/7", outcome: "both blue" }] },
  ],
};

describe("renderDiagram: network", () => {
  const svg = renderDiagram(network);
  it("draws every vertex label and weight, with its alt text for screen readers and no hover tooltip", () => {
    for (const label of ["A", "B", "C", "D", "7", "8", "5", "11", "4.5"]) expect(svg).toContain(`>${label}<`);
    expect(svg).toMatch(/^<svg [^>]*role="img" aria-label="Weighted network A to D"/);
    expect(svg).not.toContain("<title");
    expect(svg).toContain('stroke="currentColor"');
    expect(svg).toContain('stroke-width="3.4"'); // the highlighted edge
  });
  it("is deterministic and finite", () => {
    expect(renderDiagram(network)).toBe(svg);
    expect(numbersFinite(svg)).toBe(true);
  });
  it("lays vertices out on a circle when no positions are given, and draws loops, parallel edges and arrows", () => {
    const out = renderDiagram({
      kind: "network",
      alt: "Directed multigraph",
      directed: true,
      vertices: ["P", "Q", "R"],
      edges: [["P", "Q", 2], ["Q", "P", 3], ["R", "R", 1], ["Q", "R"]],
    });
    expect(numbersFinite(out)).toBe(true);
    expect(out).toMatch(/<path d="M[^"]*Q/); // a curved parallel edge
    expect(out).toMatch(/<path d="M[^"]*A11 11 0 1/); // the loop
    expect(out.match(/stroke-width="1" fill="currentColor"/g)?.length).toBeGreaterThanOrEqual(4); // arrowheads
  });
  it("never puts a weight on its edge", () => {
    const out = renderDiagram({ kind: "network", alt: "One edge", vertices: [{ id: "A", x: 0, y: 0 }, { id: "B", x: 4, y: 0 }], edges: [["A", "B", 9]] });
    const lineY = Number(/<line [^>]*y1="([-\d.]+)"/.exec(out)?.[1]);
    const baseline = Number(/<text x="[-\d.]+" y="([-\d.]+)"[^>]*>9</.exec(out)?.[1]);
    const centre = baseline - 13 * 0.35;
    expect(Math.abs(centre - lineY)).toBeGreaterThan(13 * 0.5 + 2); // half the text height, plus a gap
  });
});

describe("renderDiagram: plane", () => {
  it("plots a function with a shaded region and π tick labels", () => {
    const svg = renderDiagram(sine);
    expect(svg).toContain("π/2");
    expect(svg).toContain("3π/2");
    expect(svg).toContain('fill-opacity="0.18"');
    expect(svg).toContain('<tspan font-style="italic">y</tspan> = 2sin <tspan font-style="italic">x</tspan> + 1');
    expect(numbersFinite(svg)).toBe(true);
    expect(renderDiagram(sine)).toBe(svg);
  });
  it("breaks the curve at asymptotes and jumps instead of joining across them", () => {
    const svg = renderDiagram({ kind: "plane", alt: "tan", xRange: [-4, 4], yRange: [-5, 5], elements: [{ fn: "tan(x)" }, { fn: "1/x" }, { fn: "floor(x)" }] });
    const paths = [...svg.matchAll(/<path d="([^"]+)" stroke-width="1.8"/g)].map((m) => m[1]);
    expect(paths).toHaveLength(3);
    expect(paths[0].match(/M/g)!.length).toBeGreaterThanOrEqual(3); // tan: three branches in [-4, 4]
    expect(paths[1].match(/M/g)!.length).toBe(2); // 1/x: two branches
    expect(paths[2].match(/M/g)!.length).toBeGreaterThanOrEqual(8); // floor: one piece per step
    expect(numbersFinite(svg)).toBe(true);
  });
  it("draws a geometry figure with vertex, side and angle labels and a right-angle mark", () => {
    const svg = renderDiagram(triangle);
    for (const label of ["5 cm", "12 cm", "θ"]) expect(svg).toContain(label);
    for (const label of ["A", "B", "C"]) expect(svg).toContain(`<tspan font-style="italic">${label}</tspan>`);
    expect(svg).not.toContain("O</text>"); // no axes, no origin
    expect(svg).toMatch(/A[\d.]+ [\d.]+ 0 0 [01]/); // the θ arc
    expect(numbersFinite(svg)).toBe(true);
  });
  it("draws histogram bars, a box plot and the other elements", () => {
    const svg = renderDiagram({
      kind: "plane",
      alt: "Everything",
      xRange: [-5, 5],
      yRange: [-5, 5],
      grid: true,
      xLabel: "x",
      yLabel: "f(x)",
      elements: [
        { bars: [{ x0: 0, x1: 1, h: 2 }, { x0: 1, x1: 3, h: 1 }] },
        { box: { min: -4, q1: -2, median: -1, q3: 1, max: 3, y: -3, outliers: [4.5] } },
        { point: [1, 1], label: "P_1", open: true },
        { segment: [[0, 0], [2, 2]], label: "s", dashed: true },
        { line: [[0, 1], [1, 2]], label: "L" },
        { circle: { c: [0, 0], r: 2, label: "C" } },
        { vector: { from: [0, 0], to: [3, -1], label: "v" } },
        { asymptote: { x: 2, label: "x = 2" } },
        { asymptote: { y: -1 } },
        { text: { at: [-3, 3], value: "x^2 + y^2 = 4" } },
      ],
    });
    expect(svg).toContain('<tspan dy="3.9" font-size="9.36">1</tspan>'); // P₁ subscript
    expect(svg).toContain('<tspan dy="-5.46" font-size="9.36">2</tspan>'); // x² superscript
    expect(svg).toContain("<ellipse");
    expect(svg).toContain('stroke-dasharray="6 4"');
    expect(svg).toContain("var(--ac-surface,#fff)"); // the open point
    expect(numbersFinite(svg)).toBe(true);
  });
  it("fits ranges to the elements when xRange and yRange are left out", () => {
    const svg = renderDiagram({ kind: "plane", alt: "Points", axes: false, elements: [{ point: [100, 100] }, { point: [300, 200], label: "Q" }] });
    expect(numbersFinite(svg)).toBe(true);
    expect(svg).toContain(">Q<");
  });
});

describe("renderDiagram: tree", () => {
  const svg = renderDiagram(tree);
  it("writes probabilities on branches and outcomes at the leaves", () => {
    for (const label of ["3/8", "2/7", "5/7", "0.625", "3/7", "4/7", "both blue"]) expect(svg).toContain(label);
    expect(svg).toContain('<tspan font-style="italic">R</tspan>, <tspan font-style="italic">B</tspan>'); // auto outcome "R, B"
    expect(numbersFinite(svg)).toBe(true);
    expect(renderDiagram(tree)).toBe(svg);
  });
});

describe("escaping", () => {
  it("escapes every label, the alt text and the caption", () => {
    const evil = "<script>alert(1)</script>";
    const specs = [
      { ...network, alt: evil, vertices: [{ id: "A", label: evil }, "B"], edges: [{ from: "A", to: "B", label: evil }], highlight: [] },
      { kind: "plane", alt: evil, xRange: [0, 1], yRange: [0, 1], xLabel: "<b>", elements: [{ text: { at: [0.5, 0.5], value: evil } }, { point: [0, 0], label: evil }] },
      { kind: "tree", alt: evil, branches: [{ label: "<i>", p: "<img onerror=1>", outcome: evil }] },
    ];
    for (const spec of specs) {
      const errors = diagramSpecErrors(spec);
      expect(errors).toEqual([]);
      const svg = renderDiagram(spec);
      expect(svg).not.toMatch(/<script|<img|<b>|<i>|<[^>]* onerror=/);
      expect(svg).toContain("&lt;");
    }
  });
  it("has no passthrough fields: unknown keys are errors", () => {
    expect(diagramSpecErrors({ ...network, svg: "<svg/>" })).toContain('network: unknown field "svg"');
    expect(diagramSpecErrors({ ...sine, elements: [{ html: "<b>x</b>" }] })[0]).toMatch(/element 1: unknown element/);
  });
});

describe("validation", () => {
  const first = (spec: unknown) => diagramSpecErrors(spec)[0] ?? "";
  it("names the problem in a few words", () => {
    expect(first({ ...network, kind: "graph" })).toBe('kind must be "network", "plane", "tree", "circuit", "rays", "flow" or "field"');
    expect(first({ ...network, alt: undefined })).toBe("alt is required: describe the diagram in words");
    expect(first({ ...network, edges: [["A", "Z", 3]] })).toBe('edge 1: no vertex "Z"');
    expect(first({ ...network, highlight: ["A-C"] })).toBe('highlight "A-C": there is no edge A-C');
    expect(first({ ...network, vertices: [{ id: "A", x: 1, y: 1 }, "B"], edges: [] })).toBe("give x and y for every vertex, or for none (circle layout)");
    expect(first({ ...sine, xRange: [5, 1] })).toBe("xRange is reversed or empty: write [low, high]");
    expect(first({ ...sine, elements: [{ fn: "2q + 1" }] })).toMatch(/^element 1 \(fn\): fn "2q \+ 1" does not parse/);
    expect(first({ ...sine, elements: [{ fn: "x", point: [0, 0] }] })).toBe("element 1: one of fn, point per element");
    expect(first({ ...sine, elements: [{ box: { min: 5, q1: 2, median: 3, q3: 4, max: 9 } }] })).toBe("element 1 (box): needs min ≤ q1 ≤ median ≤ q3 ≤ max");
    expect(first({ ...triangle, elements: [{ polygon: [[0, 0], [1, 1]] }] })).toMatch(/polygon is 3–40 points/);
    expect(first({ ...triangle, elements: [{ point: [0, Infinity] }] })).toBe("element 1 (point): point is [x, y] with numbers");
    expect(first({ ...triangle, elements: [{ point: [0, 0], label: "$x$" }] })).toMatch(/label is plain text: no \$/);
    expect(first({ kind: "plane", alt: "f", elements: [{ fn: "x^2" }] })).toBe("fn, line, shade and asymptote need xRange and yRange");
    expect(first({ ...network, alt: "x".repeat(401) })).toBe("alt is over 400 characters");
    expect(first({ ...network, edges: [["A", "B"], ["A", "B"], ["B", "A"], ["A", "B"], ["A", "B"]] })).toBe("more than 4 edges between A and B");
  });
  it("enforces the size limits", () => {
    const many = Array.from({ length: 61 }, (_, i) => `V${i}`);
    expect(first({ kind: "network", alt: "big", vertices: many })).toBe("more than 60 vertices");
    const bars = Array.from({ length: 301 }, (_, i) => ({ x0: i, x1: i + 1, h: 1 }));
    expect(first({ kind: "plane", alt: "big", xRange: [0, 301], yRange: [0, 2], ticks: 10, elements: [{ bars }] })).toBe("more than 300 elements");
    const wide = (depth: number): unknown[] => Array.from({ length: 6 }, (_, i) => ({ label: `L${i}`, ...(depth > 1 ? { children: wide(depth - 1) } : {}) }));
    expect(diagramSpecErrors({ kind: "tree", alt: "big", branches: wide(3) })).toContain("more than 40 leaves");
    expect(first({ ...sine, ticks: 0.01 })).toBe("ticks are too close: more than 60 on an axis");
  });
  it("finds every block in a text field and reports bad JSON and unclosed blocks", () => {
    const text = `Intro\n\n${block(network)}\n\nMiddle\n\n\`\`\`diagram\n{ "kind": "network", \n\`\`\`\n\nEnd\n\n\`\`\`diagram\n{}`;
    const errors = diagramErrors(text);
    expect(errors[0]).toMatch(/^Diagram 2: not valid JSON/);
    expect(errors[1]).toBe("Diagram 3: no closing ``` line");
    expect(errors).toHaveLength(2);
    expect(readDiagram(JSON.stringify(network))).toHaveProperty("spec");
  });
  it("runs in the question computer check, and texErrors ignores diagram JSON", () => {
    const bad = block({ ...network, edges: [["A", "Q"]] });
    const q: ImportQuestion = {
      code: "DP-AI-GRA-L1-01",
      mode: "ladder",
      rung: 1,
      stem: `The network is shown.\n\n${bad}`,
      parts: [
        {
          label: "a",
          kind: "self",
          marks: 1,
          criterion: "A",
          text: `Find $x$.\n\n${block({ ...tree, alt: "" })}`,
          solution: "Done.",
          scheme: ["A1 done"],
          options: [block(network)],
        } as never,
      ],
    };
    const { errors } = questionErrors(q);
    expect(errors).toContain('DP-AI-GRA-L1-01: Diagram 1: edge 1: no vertex "Q"');
    expect(errors).toContain("DP-AI-GRA-L1-01(a): Diagram 1: alt is empty");
    expect(errors).toContain("DP-AI-GRA-L1-01(a): diagrams go in the stem, part text or solution");
    expect(texErrors(block({ ...network, alt: "costs $5" }))).toEqual([]);
  });
});

describe("rich.ts integration", () => {
  it("draws a diagram between paragraphs, and maths around it still renders", () => {
    const html = renderRich(`The graph of $y = x^2$ is below.\n\n${block(sine)}\n\nFind **the area** of the shaded region.\n\n- one\n- two`);
    expect(html.indexOf("<p>The graph of")).toBe(0);
    expect(html).toContain('<div class="rs-diagram rs-diagram-medium"><svg ');
    expect(html).toMatch(/<\/svg><\/div><p>Find <strong>the area<\/strong>/);
    expect(html).toContain('class="katex"');
    expect(html).toContain("<ul><li>one</li><li>two</li></ul>");
  });
  it("keeps JSON blank lines inside the block and reads a block with no blank line around it", () => {
    const text = "Look:\n```diagram\n{\n\n\"kind\": \"tree\", \"alt\": \"t\", \"branches\": [{\"label\": \"H\", \"p\": 0.5}, {\"label\": \"T\", \"p\": 0.5}]\n}\n```\nThen answer.";
    const html = renderRich(text);
    expect(html).toBe(`<p>Look:</p>${html.slice(12, html.indexOf("</div>") + 6)}<p>Then answer.</p>`);
    expect(html).toContain("<svg");
  });
  it("shows a short note for a broken block instead of throwing", () => {
    const html = renderRich(`Before\n\n${block({ kind: "network", alt: "x", vertices: ["A"], edges: [["A", "<script>"]] })}\n\nAfter $x$`);
    expect(html).toContain('<div class="rs-diagram rs-diagram-error"><p>Diagram could not be drawn: edge 1: no vertex &quot;&lt;script&gt;&quot;</p></div>');
    expect(html).not.toContain("<script>");
    expect(html).toContain('class="katex"');
    expect(renderRich("```diagram\nnot json\n```")).toContain("Diagram could not be drawn: not valid JSON");
    expect(renderRich("```diagram\n{}")).toContain("Diagram could not be drawn: no closing ``` line");
  });
  it("renders a caption and keeps the old behaviour for text with no diagrams", () => {
    expect(renderRich(block({ ...tree, caption: "Figure <1>", width: "small" }))).toMatch(/<div class="rs-diagram rs-diagram-small"><svg [\s\S]*<\/svg><p class="rs-diagram-caption">Figure &lt;1&gt;<\/p><\/div>$/);
    expect(renderRich("a\n\nb")).toBe("<p>a</p><p>b</p>");
    expect(renderRich("| x | y |\n|---|---|\n| 1 | 2 |")).toContain('<div class="rs-table">');
    expect(renderRich("Costs \\$5 and \\$6")).toBe("<p>Costs $5 and $6</p>");
  });
  it("plainText uses the alt text", () => {
    expect(plainText(`See:\n\n${block(tree)}`)).toBe("See: Diagram: Two picks without replacement");
    expect(replaceDiagrams("a\n```diagram\n{}\n```\nb", () => "X")).toBe("a\nX\nb");
  });
});

describe("exam graph paper", () => {
  const plane = (extra: object) => renderDiagram({ kind: "plane", alt: "A graph.", grid: true, xRange: [0, 10], yRange: [-20, 100], elements: [{ fn: "9x" }], ...extra });
  const fine = 'stroke-width="0.6"';

  it("draws fine squares between numbered lines, but never when the squares are units or multiples of pi", () => {
    expect(plane({ ticks: { x: 2, y: 20 } })).toContain(fine);
    expect(plane({ ticks: { x: 1, y: 20 } })).not.toContain(fine);
    expect(plane({ ticks: { x: "pi/2", y: 20 } })).not.toContain(fine);
    expect(plane({ ticks: { x: 2, y: 20 }, grid: false })).not.toContain(fine);
  });

  it("writes the numbers on the axes after the curve, with a clear edge", () => {
    const svg = plane({ ticks: { x: 2, y: 20 } });
    expect(svg.indexOf(">40</text>")).toBeGreaterThan(svg.lastIndexOf('stroke-width="1.8"'));
    expect(svg).toContain("paint-order:stroke");
  });
});

describe("box plots on one scale", () => {
  const plots = (n: number) => ({
    kind: "plane",
    axes: "x",
    equal: false,
    width: "small",
    alt: `${n} box plots`,
    xRange: [0, 50],
    yRange: [0, 2 * n],
    elements: Array.from({ length: n }, (_, i) => ({ box: { min: 0, q1: 10, median: 20, q3: 30, max: 40, y: 2 * i + 1 } })),
  });
  /** Top and bottom of each box: the only closed shapes drawn. */
  const boxes = (n: number) =>
    [...(renderDiagram(plots(n) as never) as string).matchAll(/<path d="(M[^"]*Z)"/g)]
      .map((m) => [...m[1].matchAll(/-?[\d.]+[ ,](-?[\d.]+)/g)].map((v) => Number(v[1])))
      .map((ys) => [Math.min(...ys), Math.max(...ys)])
      .sort((a, b) => a[0] - b[0]);

  it("keeps two, three and four boxes apart", () => {
    for (const n of [2, 3, 4]) {
      const b = boxes(n).filter(([top, bottom]) => bottom - top > 20);
      expect(b).toHaveLength(n);
      for (let i = 1; i < n; i += 1) expect(b[i][0] - b[i - 1][1]).toBeGreaterThan(8);
    }
  });
});
