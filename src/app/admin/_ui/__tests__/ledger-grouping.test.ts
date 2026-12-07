import { describe, expect, it } from "vitest";

import {
  GROUP_PARAM,
  type MultiSortState,
  bandRows,
  groupHref,
  groupedOrderBy,
  parseGroup,
} from "../ledger-state";

/**
 * Grouping, which is really an ordering rule plus a rendering rule.
 *
 * The property that matters: the group key must be the PRIMARY sort. If it is
 * not, the rows arrive interleaved and the table draws a band header above
 * every run of one row — "New (1), Contacted (1), New (1)" — which looks like
 * a rendering bug but is really a query bug.
 */

const SORTABLE = ["name", "status", "createdAt"];

describe("parseGroup", () => {
  it("reads a published column", () => {
    expect(parseGroup({ group: "status" }, SORTABLE)).toBe("status");
  });

  it("refuses a column the surface did not publish", () => {
    // Grouping reaches `orderBy`, so an unvalidated key here is the same
    // injection as an unvalidated sort key.
    expect(parseGroup({ group: "passwordHash" }, SORTABLE)).toBeNull();
    expect(parseGroup({ group: "adminNotes" }, SORTABLE)).toBeNull();
  });

  it("treats an empty allow-list as nothing groupable", () => {
    expect(parseGroup({ group: "status" }, [])).toBeNull();
  });

  it("is null when absent or blank", () => {
    expect(parseGroup({}, SORTABLE)).toBeNull();
    expect(parseGroup({ group: "" }, SORTABLE)).toBeNull();
    expect(parseGroup({ group: "   " }, SORTABLE)).toBeNull();
  });
});

describe("groupedOrderBy", () => {
  const sort: MultiSortState = [
    { key: "name", direction: "asc" },
    { key: "createdAt", direction: "desc" },
  ];

  it("forces the group key to the front", () => {
    expect(groupedOrderBy("status", sort)).toEqual([
      { status: "asc" },
      { name: "asc" },
      { createdAt: "desc" },
    ]);
  });

  it("keeps the user's direction when they also sorted by the group column", () => {
    const withGroupSorted: MultiSortState = [
      { key: "status", direction: "desc" },
      { key: "name", direction: "asc" },
    ];
    expect(groupedOrderBy("status", withGroupSorted)).toEqual([
      { status: "desc" },
      { name: "asc" },
    ]);
  });

  it("does not repeat the group column further down the order", () => {
    const ordered = groupedOrderBy("name", sort);
    const keys = ordered.flatMap((entry) => Object.keys(entry));
    expect(keys.filter((key) => key === "name")).toHaveLength(1);
  });

  it("is the plain sort when nothing is grouped", () => {
    expect(groupedOrderBy(null, sort)).toEqual([{ name: "asc" }, { createdAt: "desc" }]);
  });

  it("is just the group when there is no other sort", () => {
    expect(groupedOrderBy("status", [])).toEqual([{ status: "asc" }]);
  });
});

describe("groupHref", () => {
  it("sets the group and returns to page 1", () => {
    const href = groupHref("/admin/leads", { page: "7" }, null, "status");
    expect(href).toContain(`${GROUP_PARAM}=status`);
    // Page 7 of the previous order is a slice unrelated to the new bands.
    expect(href).not.toContain("page=7");
  });

  it("clicking the active group clears it", () => {
    const href = groupHref("/admin/leads", { group: "status" }, "status", "status");
    expect(href).not.toContain(`${GROUP_PARAM}=status`);
  });

  it("keeps the filter", () => {
    const href = groupHref("/admin/leads", { f: "status:is:new" }, null, "createdAt");
    expect(href).toContain("f=status");
  });
});

describe("bandRows", () => {
  const rows = [
    { id: "a", status: "new" },
    { id: "b", status: "new" },
    { id: "c", status: "closed" },
    { id: "d", status: "closed" },
    { id: "e", status: "spam" },
  ];

  it("splits an ordered page into contiguous bands", () => {
    const bands = bandRows(rows, (row) => row.status);
    expect(bands.map((band) => [band.value, band.rows.length])).toEqual([
      ["new", 2],
      ["closed", 2],
      ["spam", 1],
    ]);
  });

  it("reports interleaving honestly instead of re-bucketing", () => {
    // If the query forgot to order by the group key, the table should SHOW
    // that rather than silently reordering the page and disagreeing with what
    // the database returned.
    const interleaved = [
      { id: "a", status: "new" },
      { id: "b", status: "closed" },
      { id: "c", status: "new" },
    ];
    const bands = bandRows(interleaved, (row) => row.status);
    expect(bands).toHaveLength(3);
    expect(bands.map((band) => band.value)).toEqual(["new", "closed", "new"]);
  });

  it("handles an empty page and a single row", () => {
    expect(bandRows([], (row: { status: string }) => row.status)).toEqual([]);
    expect(bandRows([rows[0]!], (row) => row.status)).toEqual([
      { value: "new", rows: [rows[0]] },
    ]);
  });

  it("bands an empty value rather than dropping those rows", () => {
    const withBlank = [{ id: "a", status: "" }, { id: "b", status: "" }];
    const bands = bandRows(withBlank, (row) => row.status);
    expect(bands).toHaveLength(1);
    expect(bands[0]!.rows).toHaveLength(2);
  });

  it("preserves every row exactly once", () => {
    const bands = bandRows(rows, (row) => row.status);
    expect(bands.flatMap((band) => band.rows)).toEqual(rows);
  });
});
