import { describe, expect, it } from "vitest";

import { isPattern, PATTERNS, patternOf, patternsFor } from "../patterns";
import { suiteQuestionErrors } from "../validate";

describe("past-paper patterns", () => {
  it("has unique ids, each in one subject", () => {
    const ids = Object.values(PATTERNS).flat().map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(patternsFor("Mathematics").every((p) => p.id.startsWith("m-"))).toBe(true);
    expect(patternsFor("Art")).toEqual([]);
  });

  it("knows a pattern by id", () => {
    expect(isPattern("m-pattern-table")).toBe(true);
    expect(patternOf("m-pattern-table")?.task).toBe(2);
    expect(isPattern("m-made-up")).toBe(false);
  });

  it("rejects an unknown pattern on import", () => {
    const suite = { branches: [], skills: [], mocks: [] };
    const errors = suiteQuestionErrors({ code: "X-1", mode: "paper", stem: "s", parts: [], pattern: "nope" } as never, suite);
    expect(errors.some((e) => e.includes('pattern "nope"'))).toBe(true);
  });
});
