import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { Markdown } from "../Markdown";

describe("inline markdown", () => {
  it("keeps a link wrapped in bold or italic a working link", () => {
    const html = render(<Markdown content={"See **[the pass](/resources/all-access-pass/)** and *[a mock](/resources/x/)* now."} />).container.innerHTML;
    expect(html).not.toContain("](/");
    expect(html).toMatch(/<strong[^>]*><a [^>]*href="\/resources\/all-access-pass\/"[^>]*>the pass<\/a><\/strong>/);
    expect(html).toMatch(/<em><a [^>]*href="\/resources\/x\/"[^>]*>a mock<\/a><\/em>/);
  });

  it("still renders plain bold and italic as text", () => {
    const html = render(<Markdown content={"A **bold** and *quiet* word."} />).container.innerHTML;
    expect(html).toMatch(/<strong[^>]*>bold<\/strong>/);
    expect(html).toContain("<em>quiet</em>");
  });
});
