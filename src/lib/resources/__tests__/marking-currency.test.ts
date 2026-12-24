import { describe, expect, it } from "vitest";
import { markPart } from "../marking";

const part = (answer: number[], unit?: string) =>
  ({ label: "a", kind: "num", marks: 2, criterion: "AO1", answer, unit, scheme: ["M1 method", "A1 value"] }) as never;

describe("currency codes around a typed amount", () => {
  it("reads the amount with any currency code the questions use, before or after it", () => {
    for (const typed of ["CHF 1200", "1200 CHF", "AUD 1 200", "CAD 1,200", "SGD 1200", "NZD1200", "JPY 1200", "nok 1200", "ZAR 1200"]) {
      expect(markPart(part([1200]), typed).got, typed).toBe(2);
    }
  });

  it("reads dollar signs with country letters", () => {
    for (const typed of ["A$1200", "NZ$ 1200", "S$1200", "C$1,200", "HK$1200", "US$1200"]) {
      expect(markPart(part([1200]), typed).got, typed).toBe(2);
    }
  });

  it("still rejects a wrong amount and keeps two amounts apart", () => {
    expect(markPart(part([1200]), "CHF 1250").got).toBe(0);
    expect(markPart(part([1200, 950]), "CHF 1200, CHF 950").got).toBe(2);
  });

  it("keeps working when the part names the currency as its unit", () => {
    expect(markPart(part([11359], "AUD"), "AUD 11 359").got).toBe(2);
    expect(markPart(part([11359], "AUD"), "11 359 AUD").got).toBe(2);
  });
});
