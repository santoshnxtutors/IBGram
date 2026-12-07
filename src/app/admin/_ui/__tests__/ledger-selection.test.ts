import { describe, expect, it } from "vitest";

import {
  EMPTY_SELECTION,
  MAX_SORT_KEYS,
  type MultiSortState,
  type Selection,
  allOnPageSelected,
  isRowSelected,
  nextMultiSortFor,
  parseMultiSort,
  selectRange,
  selectionCount,
  serialiseMultiSort,
  toPrismaOrderBy,
  toggleRow,
} from "../ledger-state";

/**
 * Multi-column sort and row selection.
 *
 * The selection cases matter more than they look. "Select all 4,812 matching"
 * cannot be a list of ids — only 50 are on the page — so it is stored as the
 * filter plus an exclusion list. Every operation therefore has two meanings
 * depending on the mode, and getting the "matching" one wrong produces a bulk
 * action that reports 4,812 rows and touches 50, which looks like it worked.
 */

const SORTABLE = ["name", "createdAt", "status", "amount"];

describe("parseMultiSort", () => {
  it("reads an ordered list, most significant first", () => {
    expect(parseMultiSort({ sort: "-createdAt,name" }, SORTABLE)).toEqual([
      { key: "createdAt", direction: "desc" },
      { key: "name", direction: "asc" },
    ]);
  });

  it("parses a single key identically to the old single-sort URL", () => {
    expect(parseMultiSort({ sort: "name" }, SORTABLE)).toEqual([{ key: "name", direction: "asc" }]);
    expect(parseMultiSort({ sort: "-name" }, SORTABLE)).toEqual([{ key: "name", direction: "desc" }]);
  });

  it("drops keys the surface did not declare sortable", () => {
    // The injection guard: an unvalidated key reaching `orderBy` lets a URL
    // order by any column in the table, including ones never rendered.
    expect(parseMultiSort({ sort: "passwordHash,name" }, SORTABLE)).toEqual([
      { key: "name", direction: "asc" },
    ]);
    expect(parseMultiSort({ sort: "passwordHash" }, SORTABLE)).toEqual([]);
  });

  it("treats an empty allow-list as nothing sortable, not everything", () => {
    expect(parseMultiSort({ sort: "name" }, [])).toEqual([]);
  });

  it("ignores a repeated key rather than producing an ambiguous order", () => {
    expect(parseMultiSort({ sort: "name,-name" }, SORTABLE)).toEqual([
      { key: "name", direction: "asc" },
    ]);
  });

  it("caps the number of sort keys", () => {
    const parsed = parseMultiSort({ sort: "name,createdAt,status,amount" }, SORTABLE);
    expect(parsed).toHaveLength(MAX_SORT_KEYS);
  });

  it("survives junk without throwing", () => {
    expect(parseMultiSort({ sort: ",,,-,," }, SORTABLE)).toEqual([]);
    expect(parseMultiSort({}, SORTABLE)).toEqual([]);
    expect(parseMultiSort({ sort: "" }, SORTABLE)).toEqual([]);
  });
});

describe("serialiseMultiSort", () => {
  it("round-trips through parse", () => {
    const sort: MultiSortState = [
      { key: "createdAt", direction: "desc" },
      { key: "name", direction: "asc" },
    ];
    const serialised = serialiseMultiSort(sort)!;
    expect(serialised).toBe("-createdAt,name");
    expect(parseMultiSort({ sort: serialised }, SORTABLE)).toEqual(sort);
  });

  it("returns null for no sort, so the param is removed rather than left empty", () => {
    expect(serialiseMultiSort([])).toBeNull();
  });
});

describe("nextMultiSortFor", () => {
  it("cycles asc -> desc -> cleared on a plain click", () => {
    let sort = nextMultiSortFor([], "name");
    expect(sort).toEqual([{ key: "name", direction: "asc" }]);
    sort = nextMultiSortFor(sort, "name");
    expect(sort).toEqual([{ key: "name", direction: "desc" }]);
    // A third click clears, rather than sticking on descending with no way back
    // except editing the URL.
    sort = nextMultiSortFor(sort, "name");
    expect(sort).toEqual([]);
  });

  it("replaces the whole sort on a plain click of a different column", () => {
    const sort = nextMultiSortFor([{ key: "name", direction: "asc" }], "createdAt");
    expect(sort).toEqual([{ key: "createdAt", direction: "asc" }]);
  });

  it("appends as a tiebreaker on shift-click", () => {
    const sort = nextMultiSortFor([{ key: "name", direction: "asc" }], "createdAt", {
      additive: true,
    });
    expect(sort).toEqual([
      { key: "name", direction: "asc" },
      { key: "createdAt", direction: "asc" },
    ]);
  });

  it("shift-click cycles then removes only that column", () => {
    let sort: MultiSortState = [
      { key: "name", direction: "asc" },
      { key: "createdAt", direction: "asc" },
    ];
    sort = nextMultiSortFor(sort, "name", { additive: true });
    expect(sort[0]).toEqual({ key: "name", direction: "desc" });
    sort = nextMultiSortFor(sort, "name", { additive: true });
    expect(sort).toEqual([{ key: "createdAt", direction: "asc" }]);
  });

  it("refuses to grow past the cap", () => {
    const full: MultiSortState = [
      { key: "name", direction: "asc" },
      { key: "createdAt", direction: "asc" },
      { key: "status", direction: "asc" },
    ];
    expect(nextMultiSortFor(full, "amount", { additive: true })).toEqual(full);
  });
});

describe("toPrismaOrderBy", () => {
  it("preserves precedence as an array", () => {
    expect(
      toPrismaOrderBy([
        { key: "createdAt", direction: "desc" },
        { key: "name", direction: "asc" },
      ]),
    ).toEqual([{ createdAt: "desc" }, { name: "asc" }]);
  });

  it("is empty for no sort, so the caller's default ordering stands", () => {
    expect(toPrismaOrderBy([])).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */

const PAGE = ["a", "b", "c", "d", "e"];

describe("selection in id mode", () => {
  it("starts empty", () => {
    expect(selectionCount(EMPTY_SELECTION, 100)).toBe(0);
    expect(isRowSelected(EMPTY_SELECTION, "a")).toBe(false);
  });

  it("toggles a row on and off", () => {
    let selection = toggleRow(EMPTY_SELECTION, "a");
    expect(isRowSelected(selection, "a")).toBe(true);
    expect(selectionCount(selection, 100)).toBe(1);
    selection = toggleRow(selection, "a");
    // Back to "none" rather than an empty id list, so the bulk bar disappears.
    expect(selection).toEqual(EMPTY_SELECTION);
  });

  it("selects an inclusive range in display order, in either direction", () => {
    const forward = selectRange(EMPTY_SELECTION, PAGE, "b", "d");
    expect((forward as { ids: string[] }).ids).toEqual(["b", "c", "d"]);
    const backward = selectRange(EMPTY_SELECTION, PAGE, "d", "b");
    expect((backward as { ids: string[] }).ids).toEqual(["b", "c", "d"]);
  });

  it("merges a range into an existing selection without duplicating", () => {
    const first = toggleRow(EMPTY_SELECTION, "c");
    const merged = selectRange(first, PAGE, "b", "d");
    expect((merged as { ids: string[] }).ids.sort()).toEqual(["b", "c", "d"]);
  });

  it("falls back to a plain toggle when the anchor is not on this page", () => {
    const selection = selectRange(EMPTY_SELECTION, PAGE, "zzz", "c");
    expect(isRowSelected(selection, "c")).toBe(true);
    expect(selectionCount(selection, 100)).toBe(1);
  });
});

describe("selection in matching mode", () => {
  const matching: Selection = { mode: "matching", excluded: [], estimated: 4812 };

  it("counts every matching row, not the page", () => {
    expect(selectionCount(matching, 4812)).toBe(4812);
  });

  it("treats an un-toggled row as selected", () => {
    expect(isRowSelected(matching, "anything-at-all")).toBe(true);
  });

  it("toggling a row excludes it and lowers the count", () => {
    const next = toggleRow(matching, "b");
    expect(isRowSelected(next, "b")).toBe(false);
    expect(selectionCount(next, 4812)).toBe(4811);
  });

  it("toggling twice re-includes rather than excluding twice", () => {
    const next = toggleRow(toggleRow(matching, "b"), "b");
    expect(isRowSelected(next, "b")).toBe(true);
    expect(selectionCount(next, 4812)).toBe(4812);
  });

  it("a range re-includes excluded rows instead of adding ids", () => {
    const withExclusions: Selection = { mode: "matching", excluded: ["b", "c", "d"], estimated: 10 };
    const next = selectRange(withExclusions, PAGE, "b", "c");
    expect((next as { excluded: string[] }).excluded).toEqual(["d"]);
  });

  it("never reports a negative count when more rows are excluded than match", () => {
    const odd: Selection = { mode: "matching", excluded: ["a", "b", "c"], estimated: 2 };
    expect(selectionCount(odd, 2)).toBe(0);
  });
});

describe("allOnPageSelected", () => {
  it("is false for an empty page, so the header checkbox is not ticked on no rows", () => {
    expect(allOnPageSelected(EMPTY_SELECTION, [])).toBe(false);
    expect(allOnPageSelected({ mode: "matching", excluded: [], estimated: 0 }, [])).toBe(false);
  });

  it("is true only when every visible row is selected", () => {
    const partial: Selection = { mode: "ids", ids: ["a", "b"] };
    expect(allOnPageSelected(partial, PAGE)).toBe(false);
    const full: Selection = { mode: "ids", ids: [...PAGE] };
    expect(allOnPageSelected(full, PAGE)).toBe(true);
  });

  it("is true in matching mode unless a visible row was excluded", () => {
    expect(allOnPageSelected({ mode: "matching", excluded: [], estimated: 9 }, PAGE)).toBe(true);
    expect(allOnPageSelected({ mode: "matching", excluded: ["c"], estimated: 9 }, PAGE)).toBe(false);
  });
});
