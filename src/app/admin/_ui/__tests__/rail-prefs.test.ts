import { describe, expect, it } from "vitest";

import { DEFAULT_RAIL_PREFS, parseRailPrefs, toggleRailGroup } from "../rail-prefs";

describe("parseRailPrefs", () => {
  it("reads what was saved", () => {
    expect(parseRailPrefs(JSON.stringify({ compact: true, collapsed: ["money", "logs"] }))).toEqual({
      compact: true,
      collapsed: ["money", "logs"],
    });
  });

  it("falls back to the default for anything it cannot read", () => {
    for (const raw of [null, undefined, "", "{", "null", "42", '"compact"']) {
      expect(parseRailPrefs(raw), String(raw)).toEqual(DEFAULT_RAIL_PREFS);
    }
  });

  it("keeps only string group ids, and only true turns compact on", () => {
    expect(parseRailPrefs(JSON.stringify({ compact: "yes", collapsed: ["money", 7, null, "logs"] }))).toEqual({
      compact: false,
      collapsed: ["money", "logs"],
    });
    expect(parseRailPrefs(JSON.stringify({ collapsed: "money" })).collapsed).toEqual([]);
  });

  it("bounds the list, since there are only ten groups", () => {
    const many = Array.from({ length: 500 }, (_, index) => `g${index}`);
    expect(parseRailPrefs(JSON.stringify({ collapsed: many })).collapsed).toHaveLength(20);
  });
});

describe("toggleRailGroup", () => {
  it("folds an open group and unfolds a folded one, leaving the rest", () => {
    const folded = toggleRailGroup({ compact: true, collapsed: ["logs"] }, "money");
    expect(folded).toEqual({ compact: true, collapsed: ["logs", "money"] });
    expect(toggleRailGroup(folded, "logs")).toEqual({ compact: true, collapsed: ["money"] });
  });
});
