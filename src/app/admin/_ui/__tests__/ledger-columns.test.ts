import { describe, expect, it } from "vitest";

import { applyColumnPreference } from "../ledger-state";

/**
 * Column visibility.
 *
 * Every rule here exists to keep a stored preference from breaking a table
 * later: a saved view outlives the column list it was saved against, so the
 * question is never "did it apply?" but "what happens when it no longer fits?"
 */

type Col = { key: string; primary?: boolean };

const COLUMNS: Col[] = [
  { key: "name", primary: true },
  { key: "email" },
  { key: "phone" },
  { key: "status" },
  { key: "createdAt" },
];

describe("applyColumnPreference", () => {
  it("returns the surface default when nothing is stored", () => {
    // Empty means "follow the surface", not "show nothing" — so a view saved
    // before a column existed still picks it up.
    expect(applyColumnPreference(COLUMNS, [])).toEqual(COLUMNS);
  });

  it("keeps only the chosen columns, in the chosen order", () => {
    expect(applyColumnPreference(COLUMNS, ["status", "name", "email"]).map((c) => c.key)).toEqual([
      "status",
      "name",
      "email",
    ]);
  });

  it("drops a key that no longer exists rather than rendering a blank column", () => {
    expect(applyColumnPreference(COLUMNS, ["name", "deletedColumn", "status"]).map((c) => c.key)).toEqual(
      ["name", "status"],
    );
  });

  it("ignores a duplicate key", () => {
    expect(applyColumnPreference(COLUMNS, ["name", "status", "status"]).map((c) => c.key)).toEqual([
      "name",
      "status",
    ]);
  });

  it("re-inserts the primary column when a stored view left it out", () => {
    // The primary cell is the row's <th>; without it every row loses its
    // accessible name and the table reads as values belonging to nobody.
    const result = applyColumnPreference(COLUMNS, ["email", "status"]);
    expect(result.map((c) => c.key)).toEqual(["name", "email", "status"]);
    expect(result[0]!.primary).toBe(true);
  });

  it("falls back to the default when the preference matches nothing at all", () => {
    expect(applyColumnPreference(COLUMNS, ["gone", "also-gone"]).map((c) => c.key)).toEqual(
      COLUMNS.map((c) => c.key),
    );
  });

  it("never returns an empty list", () => {
    for (const preference of [[], [""], ["__proto__"], ["constructor"]]) {
      expect(applyColumnPreference(COLUMNS, preference).length).toBeGreaterThan(0);
    }
  });

  it("does not mutate the surface's column array", () => {
    const original = [...COLUMNS];
    applyColumnPreference(COLUMNS, ["status"]);
    expect(COLUMNS).toEqual(original);
  });

  it("works for a surface with no primary column", () => {
    const noPrimary: Col[] = [{ key: "a" }, { key: "b" }];
    expect(applyColumnPreference(noPrimary, ["b"]).map((c) => c.key)).toEqual(["b"]);
  });
});
