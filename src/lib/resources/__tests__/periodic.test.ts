import { describe, expect, it } from "vitest";

import { ELEMENTS } from "../periodic";

const at = (symbol: string) => ELEMENTS.find((e) => e.symbol === symbol)!;

describe("periodic table", () => {
  it("has all 118 elements, each in its own cell", () => {
    expect(ELEMENTS).toHaveLength(118);
    expect(new Set(ELEMENTS.map((e) => `${e.row}-${e.col}`)).size).toBe(118);
  });

  it("puts elements in the right group and period", () => {
    expect([at("Na").group, at("Na").period]).toEqual([1, 3]);
    expect([at("Al").group, at("Al").period]).toEqual([13, 3]);
    expect([at("Fe").group, at("Fe").period]).toEqual([8, 4]);
    expect([at("Hf").group, at("Hf").period]).toEqual([4, 6]);
    expect([at("Rn").group, at("Rn").period]).toEqual([18, 6]);
    expect([at("Og").group, at("Og").period]).toEqual([18, 7]);
    expect([at("La").row, at("Lu").col, at("Lr").row]).toEqual([9, 17, 10]);
    expect(at("Cl").mass).toBe("35.5");
  });
});
