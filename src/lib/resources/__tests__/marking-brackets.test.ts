import { describe, expect, it } from "vitest";
import { markPart, normaliseMaths } from "../marking";
import type { Part } from "../types";

describe("functions typed without brackets", () => {
  it("reads them as IB prints them", () => {
    expect(normaliseMaths("1 + ln 2")).toBe("1 + ln(2)");
    expect(normaliseMaths("2sinx")).toBe("2sin(x)");
    expect(normaliseMaths("ln x^2")).toBe("ln(x^2)");
    expect(normaliseMaths("sin 2x")).toBe("sin(2x)");
    expect(normaliseMaths("Ln2")).toBe("ln(2)");
    expect(normaliseMaths("sin x cos x")).toBe("sin(x) cos(x)");
    // Bracketed input and other words are left alone.
    expect(normaliseMaths("ln(2) + sin(x)")).toBe("ln(2) + sin(x)");
    expect(normaliseMaths("asin x")).toBe("asin(x)");
    expect(normaliseMaths("3 - 1/e")).toBe("3 - 1/e");
  });

  it("marks an exact answer typed without brackets", () => {
    const part = { label: "a", text: "", marks: 1, kind: "num", criterion: "AO1", answer: [1 + Math.log(2)], solution: "", scheme: [] } as unknown as Part;
    expect(markPart(part, "1+ln2").correct).toBe(true);
    expect(markPart(part, "ln(2e)").correct).toBe(true);
    expect(markPart(part, "ln2").correct).toBe(false);
  });
});
