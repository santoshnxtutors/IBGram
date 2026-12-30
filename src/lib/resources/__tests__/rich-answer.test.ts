import { describe, expect, it } from "vitest";

import { renderAnswer, renderInline } from "../rich";

describe("renderAnswer", () => {
  it("draws an answer saved as bare LaTeX", () => {
    for (const bare of ["\\ln 2", "\\dfrac{2^p}{2\\ln 2}", "p_c = 25.8", "t^{2} + 1", "9.28 \\text{ cm}", "15,\\ 32\\,768"]) {
      expect(renderAnswer(bare)).toBe(renderInline(`$${bare}$`));
      expect(renderAnswer(bare)).toContain("katex");
      expect(renderAnswer(bare)).not.toContain("katex-error");
    }
  });

  it("leaves words, numbers and marked maths as they are", () => {
    for (const text of ["$x = 2$", "least $-e$; greatest $3$", "250 thousand CAD", "(i) 2; (ii) 1", "about 5 cm^2", "2.5", "\\$40"]) {
      expect(renderAnswer(text)).toBe(renderInline(text));
    }
  });
});
