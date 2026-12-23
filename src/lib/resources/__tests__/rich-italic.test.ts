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
