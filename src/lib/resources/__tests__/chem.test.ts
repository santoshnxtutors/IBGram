import { describe, expect, it } from "vitest";

import { balanceProblem, compareChem, formatChemInput, parseChem, prettyChem } from "../chem";
import { markPart } from "../marking";
import type { Part } from "../types";

const level = (given: string, key: string, states = false) => compareChem(given, key, { states }).level;

describe("chemistry answers", () => {
  it("reads formulae case-sensitively, with brackets and hydrates", () => {
    expect(level("CO", "CO")).toBe("full");
    expect(level("Co", "CO")).toBe("none");
    expect(level("Ca(OH)2", "Ca(OH)2")).toBe("full");
    expect(level("CuSO4·5H2O", "CuSO4.5H2O")).toBe("full");
    expect(compareChem("co2", "CO2").note).toMatch(/capital/);
  });

  it("reads charges every way students type them", () => {
    expect(level("Fe3+", "Fe^3+")).toBe("full");
    expect(level("Fe³⁺", "Fe^3+")).toBe("full");
    expect(level("NH4+", "NH4^+")).toBe("full");
    expect(level("SO42-", "SO4^2-")).toBe("full");
    expect(level("SO4^2-", "SO4^2-")).toBe("full");
    expect(level("Fe2+", "Fe^3+")).toBe("none");
  });

  it("marks equations in any order, with any arrow and subscripts", () => {
    const key = "2H2 + O2 -> 2H2O";
    expect(level("2H2 + O2 -> 2H2O", key)).toBe("full");
    expect(level("O2 + 2H₂ → 2H₂O", key)).toBe("full");
    expect(level("2H2+O2=2H2O", key)).toBe("full");
    expect(level("4H2 + 2O2 -> 4H2O", key)).toBe("multiple");
    expect(level("H2 + O2 -> H2O", key)).toBe("species");
    expect(level("2H2O -> 2H2 + O2", key)).toBe("none");
    expect(level("Na+ + Cl- -> NaCl", "Na^+ + Cl^- -> NaCl")).toBe("full");
  });

  it("checks state symbols only when asked", () => {
    const key = "Mg(s) + 2HCl(aq) -> MgCl2(aq) + H2(g)";
    expect(level("Mg + 2HCl -> MgCl2 + H2", key)).toBe("full");
    expect(level("Mg + 2HCl -> MgCl2 + H2", key, true)).toBe("states");
    expect(level("Mg(s) + 2HCl(aq) -> MgCl2(aq) + H2(g)", key, true)).toBe("full");
  });

  it("knows when an answer key does not balance", () => {
    expect(balanceProblem(parseChem("2H2 + O2 -> 2H2O"))).toBeNull();
    expect(balanceProblem(parseChem("H2 + O2 -> H2O"))).toMatch(/O does not balance/);
    expect(balanceProblem(parseChem("Fe^3+ + e^- -> Fe^2+"))).toBeNull();
    expect(balanceProblem(parseChem("Fe^3+ -> Fe^2+"))).toMatch(/charge/);
  });

  it("gives partial marks on a 2-mark equation and shows it nicely", () => {
    const part: Part = { label: "a", text: "", marks: 2, kind: "chem", chem: "2H2 + O2 -> 2H2O", scheme: ["M1 formulae", "A1 balanced"] };
    expect(markPart(part, "2H2 + O2 -> 2H2O").got).toBe(2);
    expect(markPart(part, "H2 + O2 -> H2O").got).toBe(1);
    expect(markPart(part, "H2O2").got).toBe(0);
    expect(prettyChem("2H2 + O2 -> 2H2O")).toBe("2H₂ + O₂ → 2H₂O");
    expect(prettyChem("SO4^2-")).toBe("SO₄²⁻");
    expect(prettyChem("NH4+ <=> NH3 + H+")).toBe("NH₄⁺ ⇌ NH₃ + H⁺");
  });
});

describe("half-equations", () => {
  it("reads electrons", () => {
    expect(level("Cu2+ + 2e- -> Cu", "Cu^2+ + 2e^- -> Cu")).toBe("full");
    expect(level("Cu²⁺ + 2e⁻ → Cu", "Cu^2+ + 2e^- -> Cu")).toBe("full");
    expect(balanceProblem(parseChem("Cu^2+ + 2e^- -> Cu"))).toBeNull();
  });
});

describe("science numbers", () => {
  it("rejects a wrong unit, reads superscript powers of ten", async () => {
    const { markPart: mark } = await import("../marking");
    const p: Part = { label: "b", text: "", marks: 1, kind: "num", answer: [5], unit: "m/s" };
    expect(mark(p, "5 m/s").got).toBe(1);
    expect(mark(p, "5 km/h").got).toBe(0);
    const q: Part = { label: "b", text: "", marks: 1, kind: "num", answer: [3.2e-3], unit: "m/s²" };
    expect(mark(q, "3.2 × 10⁻³ m/s²").got).toBe(1);
    expect(mark(q, "3.2×10^-3 m/s^2").got).toBe(1);
    const y: Part = { label: "b", text: "", marks: 1, kind: "num", answer: [6], unit: "years" };
    expect(mark(y, "6 yrs").got).toBe(1);
  });
});

describe("formatChemInput", () => {
  const typeOut = (text: string) => [...text].reduce((v, ch) => formatChemInput(v + ch), "");

  it("formats a half-equation as it is typed", () => {
    expect(typeOut("Mg -> Mg2+ + 2e-")).toBe("Mg → Mg²⁺ + 2e⁻");
    expect(typeOut("2H2 + O2 = 2H2O")).toBe("2H₂ + O₂ → 2H₂O");
    expect(typeOut("CuSO4.5H2O")).toBe("CuSO₄·5H₂O");
  });

  it("is idempotent and keeps a typed trailing space", () => {
    const once = formatChemInput("Cu2+(aq) + 2e- -> Cu(s)");
    expect(formatChemInput(once)).toBe(once);
    expect(formatChemInput("Mg ")).toBe("Mg ");
    expect(formatChemInput("0.5O2")).toBe("0.5O₂");
  });
});

describe("formulae written the usual way", () => {
  it("does not accept the right atoms in the wrong order or without brackets", () => {
    expect(level("SK2", "K2S")).toBe("none");
    expect(level("OH2", "H2O")).toBe("none");
    expect(level("CaO2H2", "Ca(OH)2")).toBe("none");
    expect(level("H4C", "CH4")).toBe("none");
    expect(compareChem("SK2", "K2S").note).toMatch(/usual way/);
  });

  it("still accepts species in any order and unicode forms", () => {
    expect(level("O2 + 2H2 -> 2H2O", "2H2 + O2 -> 2H2O")).toBe("full");
    expect(level("Ca(OH)₂", "Ca(OH)2")).toBe("full");
    expect(level("CuSO₄·5H₂O", "CuSO4.5H2O")).toBe("full");
    expect(level("Fe3+", "Fe^3+")).toBe("full");
    expect(level("SO42-", "SO4^2-")).toBe("full");
  });
});

