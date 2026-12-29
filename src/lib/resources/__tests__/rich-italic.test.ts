import { describe, expect, it } from "vitest";

import { plainText, renderInline } from "../rich";

describe("*italic* in question text", () => {
  it("renders single-asterisk italics", () => {
    expect(renderInline("The bacterium *Escherichia coli* grows.")).toContain("<em>Escherichia coli</em>");
    expect(renderInline("*Predict* the result.")).toContain("<em>Predict</em>");
  });

  it("keeps bold and leaves multiplication alone", () => {
    expect(renderInline("**Task 1** and *note*")).toBe("<strong>Task 1</strong> and <em>note</em>");
    expect(renderInline("2 * 3 * 4")).toBe("2 * 3 * 4");
    expect(renderInline("a*b*c")).toBe("a*b*c");
  });

  it("keeps maths inside an italic sentence", () => {
    const html = renderInline('*"The graph of $y = x^2$ is stretched."* 🙂');
    expect(html.startsWith("<em>")).toBe(true);
    expect(html).toContain("katex");
    expect(html).toContain("</em>");
    expect(html).not.toContain("*");
  });

  it("renders bold that holds maths", () => {
    const html = renderInline("**Case $a = 0$.** Then $b = 1$.");
    expect(html.startsWith("<strong>")).toBe(true);
    expect(html).toContain("</strong>");
    expect(html).not.toContain("*");
  });

  it("drops the asterisks from plain text", () => {
    expect(plainText("The species *Homo sapiens* walks.")).toBe("The species Homo sapiens walks.");
  });
});

describe("a short formula and the marks that touch it", () => {
  it("stay on one line", () => {
    expect(renderInline("The wave is at $-1$. Between them")).toMatch(/^The wave is at <span class="rs-keep"><span class="katex">.*<\/span>\.<\/span> Between them$/);
    expect(renderInline('It asks "$x = 3$", or ($y$).')).toMatch(/^It asks <span class="rs-keep">&quot;<span class="katex">.*<\/span>&quot;,<\/span> or <span class="rs-keep">\(<span class="katex">.*<\/span>\)\.<\/span>$/);
  });

  it("leaves a formula without marks, a long one and a display one alone", () => {
    expect(renderInline("Take $x$ and go")).not.toContain("rs-keep");
    expect(renderInline("So $a + b + c + d + e + f + g + h = 0$.")).not.toContain("rs-keep");
    expect(renderInline("So $$x = 1$$.")).not.toContain("rs-keep");
  });

  it("keeps bold, money and escaping as they were", () => {
    expect(renderInline("**Case $a = 0$.** Then")).toMatch(/^<strong>Case <span class="rs-keep">.*\.<\/span><\/strong> Then$/);
    expect(renderInline("It costs \\$5, and $x$ < 3.")).toContain("It costs $5, and ");
    expect(renderInline("It costs \\$5, and $x$ < 3.")).toContain(" &lt; 3.");
  });
});
