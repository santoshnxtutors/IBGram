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

describe("exact answers in a part with a unit", () => {
  const volts = { label: "a", text: "", marks: 1, kind: "num", criterion: "AO1", answer: [24 / Math.PI], unit: "V", solution: "", scheme: [] } as unknown as Part;

  it("reads 24/pi as a value, not as 24 with the unit /pi", () => {
    expect(markPart(volts, "24/pi").correct).toBe(true);
    expect(markPart(volts, "24/π").correct).toBe(true);
    expect(markPart(volts, "7.64").correct).toBe(true);
  });

  it("still reads a typed unit", () => {
    expect(markPart(volts, "7.64 V").correct).toBe(true);
    expect(markPart(volts, "7.64 A").correct).toBe(false);
  });
});
