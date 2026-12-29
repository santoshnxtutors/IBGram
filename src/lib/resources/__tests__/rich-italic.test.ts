import { describe, expect, it } from "vitest";

import { plainText, renderInline, renderRich } from "../rich";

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

  it("never splits a formula that is short to look at, however long it is to type", () => {
    const line = "$\\mathbf r = \\begin{pmatrix} 1 \\\\ 0 \\\\ 2 \\end{pmatrix} + \\lambda\\begin{pmatrix} 2 \\\\ 1 \\\\ -1 \\end{pmatrix}$";
    expect(renderInline(`On ${line} now`)).toMatch(/^On <span class="rs-keep"><span class="katex">/);
    expect(renderInline("So $y = 1 + t$ here")).toContain("rs-keep");
    // A matrix with several columns, and a chain of columns, are wide: a phone has to be able to break them.
    expect(renderInline("So $\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}$ here")).not.toContain("rs-keep");
    expect(renderInline("So $x_1 + x_2 + x_3 + x_4 = 10$ here")).not.toContain("rs-keep");
    expect(renderInline("So $\\log(x + y) = \\log x + \\log y$ here")).not.toContain("rs-keep");
  });

  it("keeps each formula of a display line whole, with its arrow, and never cuts inside brackets", () => {
    const parts = (tex: string) => (renderRich(`$$${tex}$$`).match(/class="rs-link"/g) ?? []).length;
    expect(parts("5 + 2\\lambda = 9 \\quad\\Rightarrow\\quad \\lambda = 2")).toBe(2);
    expect(parts("\\sin 2A = 2\\sin A\\cos A \\qquad \\cos 2A = 1 - 2\\sin^2 A")).toBe(2);
    expect(parts("A = 5 \\quad\\text{and}\\quad B = 7 \\quad\\text{litres.}")).toBe(2);
    expect(parts("x = 2")).toBe(0);
    expect(parts("\\left(a \\quad b\\right) = \\begin{cases} 1 \\quad x > 0 \\\\ 2 \\quad x < 0 \\end{cases}")).toBe(0);
    expect(renderRich("$$a = 1 \\quad\\Rightarrow\\quad b = 2$$")).not.toContain("katex-error");
  });

  it("keeps the ending of 25th and a short unit with their number", () => {
    expect(renderInline("the $25$th value")).toMatch(/^the <span class="rs-keep"><span class="katex">.*<\/span>th<\/span> value$/);
    expect(renderInline("about $10.7$ m, so")).toMatch(/<\/span> m,<\/span> so$/);
    expect(renderInline("$14$ km")).toMatch(/<\/span> km<\/span>$/);
    expect(renderInline("for $x$ metres")).not.toContain("rs-keep");
    expect(renderInline("take $x$ this time")).not.toContain("rs-keep");
    expect(renderInline("the $3$ men")).not.toContain("rs-keep");
  });

  it("marks a column of a table that holds sentences, and leaves columns of numbers", () => {
    const html = renderRich("| Case | $n$ |\n|---|---|\n| the line lies in it | $3$ |");
    expect(html).toContain('<th class="rs-words">Case</th><th>');
    expect(html).toContain('<td class="rs-words">the line lies in it</td><td>');
  });

  it("keeps the bars of a size inside their cell, and money as money", () => {
    const html = renderRich("| Say | Do |\n|---|---|\n| Find $|AB|$ | $\\sqrt{a^2 + b^2}$ |\n| Pay \\$5 | \\$7 |");
    expect(html.match(/<td/g)).toHaveLength(4);
    expect(html).not.toContain("\\sqrt{a^2 + b^2}</td>");
    expect(html).toContain("<td>Pay $5</td><td>$7</td>");
  });
});
