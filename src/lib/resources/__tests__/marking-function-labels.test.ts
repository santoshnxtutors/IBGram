import { describe, expect, it } from "vitest";
import { markPart } from "../marking";

const part = (answer: number[]) =>
  ({ label: "a", kind: "num", marks: 2, criterion: "AO1", answer, scheme: ["M1 method", "A1 value"] }) as never;

describe("a function of a name before the value", () => {
  it("reads the value after tan θ =, sin(x) =, ln k = and cos α ≈", () => {
    for (const typed of ["tan θ = 4/3", "tan(θ) = 4/3", "tan theta = 1.33", "TAN θ = 4/3"]) {
      expect(markPart(part([4 / 3]), typed).got, typed).toBe(2);
    }
    expect(markPart(part([0.6]), "sin(x) = 0.6").got).toBe(2);
    expect(markPart(part([2.3]), "ln k = 2.3").got).toBe(2);
    expect(markPart(part([0.8]), "cos α ≈ 0.8").got).toBe(2);
  });

  it("reads several labelled values, plain and with a function", () => {
    expect(markPart(part([4 * Math.sqrt(5), 2]), "R = 4√5, tan α = 2").got).toBe(2);
  });

  it("does not drop a function of a number, and still rejects a wrong value", () => {
    expect(markPart(part([0.5]), "sin 30 = 0.5").got).toBe(0);
    expect(markPart(part([4 / 3]), "tan θ = 3/4").got).toBe(0);
  });
});
