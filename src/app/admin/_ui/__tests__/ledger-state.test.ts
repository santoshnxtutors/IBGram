import { describe, expect, it } from "vitest";

import {
  DEFAULT_PAGE_SIZE,
  buildHref,
  nextSortFor,
  offsetFor,
  pageCount,
  pageHref,
  pageSizeHref,
  pageWindow,
  parsePage,
  parseSort,
  rangeLabel,
  serialiseSort,
  sortHref,
} from "../ledger-state";

// Every call names its sortable columns: an empty allow-list means "nothing is
// sortable", never "everything is". These tests previously omitted it, which
// encoded the vulnerable default.
const COLUMNS = ["name", "city", "createdAt"] as const;

describe("parseSort", () => {
  it("reads an ascending key", () => {
    expect(parseSort({ sort: "name" }, COLUMNS)).toEqual({ key: "name", direction: "asc" });
  });

  it("reads a descending key from the leading minus", () => {
    expect(parseSort({ sort: "-createdAt" }, COLUMNS)).toEqual({ key: "createdAt", direction: "desc" });
  });

  it("falls back to no sort when absent or empty", () => {
    expect(parseSort({})).toEqual({ key: null, direction: "asc" });
    expect(parseSort({ sort: "" })).toEqual({ key: null, direction: "asc" });
    expect(parseSort({ sort: "   " })).toEqual({ key: null, direction: "asc" });
    expect(parseSort({ sort: "-" })).toEqual({ key: null, direction: "asc" });
  });

  /** An unvalidated sort key reaching an ORDER BY is an injection surface. */
  it("rejects a key that is not in the allow-list", () => {
    expect(parseSort({ sort: "password" }, ["name", "city"])).toEqual({ key: null, direction: "asc" });
    expect(parseSort({ sort: "name" }, ["name", "city"])).toEqual({ key: "name", direction: "asc" });
    expect(parseSort({ sort: "-city" }, ["name", "city"])).toEqual({ key: "city", direction: "desc" });
  });

  it("reads the first value when Next passes an array", () => {
    expect(parseSort({ sort: ["name", "city"] }, COLUMNS)).toEqual({ key: "name", direction: "asc" });
  });

  it("accepts URLSearchParams too", () => {
    expect(parseSort(new URLSearchParams("sort=-name"), COLUMNS)).toEqual({ key: "name", direction: "desc" });
  });

  it("refuses every key when no allow-list is given", () => {
    // The old default let any URL value reach `orderBy`.
    expect(parseSort({ sort: "name" })).toEqual({ key: null, direction: "asc" });
    expect(parseSort({ sort: "passwordHash" })).toEqual({ key: null, direction: "asc" });
  });
});

describe("serialiseSort", () => {
  it("round-trips through parseSort", () => {
    for (const raw of ["name", "-name", "createdAt", "-createdAt"]) {
      expect(serialiseSort(parseSort({ sort: raw }, COLUMNS))).toBe(raw);
    }
  });

  it("is null when nothing is sorted", () => {
    expect(serialiseSort({ key: null, direction: "asc" })).toBeNull();
  });
});

describe("nextSortFor", () => {
  it("cycles asc then desc then off", () => {
    let state = { key: null as string | null, direction: "asc" as const };
    state = nextSortFor(state, "name");
    expect(state).toEqual({ key: "name", direction: "asc" });
    state = nextSortFor(state, "name");
    expect(state).toEqual({ key: "name", direction: "desc" });
    state = nextSortFor(state, "name");
    // The third click must clear it, or there is no way back to natural order.
    expect(state).toEqual({ key: null, direction: "asc" });
  });

  it("starts fresh when a different column is clicked", () => {
    expect(nextSortFor({ key: "name", direction: "desc" }, "city")).toEqual({ key: "city", direction: "asc" });
  });
});

describe("parsePage", () => {
  it("defaults to page 1 at the default size", () => {
    expect(parsePage({})).toEqual({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
  });

  it("reads a valid page and size", () => {
    expect(parsePage({ page: "3", per: "100" })).toEqual({ page: 3, pageSize: 100 });
  });

  it("ignores junk rather than throwing or querying with NaN", () => {
    expect(parsePage({ page: "abc", per: "xyz" })).toEqual({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
    expect(parsePage({ page: "0" })).toEqual({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
    expect(parsePage({ page: "-5" })).toEqual({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
  });

  /** An arbitrary ?per=100000 would let anyone pull the whole table in one query. */
  it("rejects a page size outside the allow-list", () => {
    expect(parsePage({ per: "100000" }).pageSize).toBe(DEFAULT_PAGE_SIZE);
    expect(parsePage({ per: "37" }).pageSize).toBe(DEFAULT_PAGE_SIZE);
    expect(parsePage({ per: "200" }).pageSize).toBe(200);
  });
});

describe("offsetFor", () => {
  it("computes a zero-based offset", () => {
    expect(offsetFor({ page: 1, pageSize: 50 })).toBe(0);
    expect(offsetFor({ page: 2, pageSize: 50 })).toBe(50);
    expect(offsetFor({ page: 9, pageSize: 25 })).toBe(200);
  });

  it("never goes negative", () => {
    expect(offsetFor({ page: 0, pageSize: 50 })).toBe(0);
    expect(offsetFor({ page: -3, pageSize: 50 })).toBe(0);
  });
});

describe("pageCount", () => {
  it("rounds up and never returns zero", () => {
    expect(pageCount(0, 50)).toBe(1);
    expect(pageCount(1, 50)).toBe(1);
    expect(pageCount(50, 50)).toBe(1);
    expect(pageCount(51, 50)).toBe(2);
    expect(pageCount(412, 50)).toBe(9);
  });

  it("survives a zero page size", () => {
    expect(pageCount(100, 0)).toBe(1);
  });
});

describe("buildHref", () => {
  it("keeps every other param when one changes", () => {
    const href = buildHref("/admin/tutors", { q: "priya", status: "active" }, { sort: "name" });
    expect(href).toContain("q=priya");
    expect(href).toContain("status=active");
    expect(href).toContain("sort=name");
  });

  it("drops a param set to null or empty", () => {
    const href = buildHref("/admin/tutors", { q: "priya", page: "4" }, { page: null });
    expect(href).toBe("/admin/tutors?q=priya");
  });

  it("returns a bare path when nothing is left", () => {
    expect(buildHref("/admin/tutors", { page: "4" }, { page: null })).toBe("/admin/tutors");
  });

  /** Two people comparing links should not differ only by param order. */
  it("is deterministic regardless of input order", () => {
    const a = buildHref("/admin/tutors", { status: "active", q: "priya" }, {});
    const b = buildHref("/admin/tutors", { q: "priya", status: "active" }, {});
    expect(a).toBe(b);
  });

  it("ignores empty incoming values", () => {
    expect(buildHref("/admin/tutors", { q: "", status: "active" }, {})).toBe("/admin/tutors?status=active");
  });
});

describe("sortHref", () => {
  it("returns to page 1 when the order changes", () => {
    const href = sortHref("/admin/tutors", { page: "7", q: "x" }, { key: null, direction: "asc" }, "name");
    expect(href).not.toContain("page=");
    expect(href).toContain("sort=name");
    expect(href).toContain("q=x");
  });

  it("clears the sort param entirely on the third click", () => {
    const href = sortHref("/admin/tutors", { sort: "-name" }, { key: "name", direction: "desc" }, "name");
    expect(href).toBe("/admin/tutors");
  });
});

describe("pageHref and pageSizeHref", () => {
  it("omits page=1 so the first page has a clean URL", () => {
    expect(pageHref("/admin/tutors", {}, 1)).toBe("/admin/tutors");
    expect(pageHref("/admin/tutors", {}, 3)).toBe("/admin/tutors?page=3");
  });

  it("omits the default size and resets to page 1 on a size change", () => {
    expect(pageSizeHref("/admin/tutors", { page: "5" }, DEFAULT_PAGE_SIZE)).toBe("/admin/tutors");
    expect(pageSizeHref("/admin/tutors", { page: "5" }, 100)).toBe("/admin/tutors?per=100");
  });
});

describe("pageWindow", () => {
  it("lists every page when there are few", () => {
    expect(pageWindow(1, 5)).toEqual([1, 2, 3, 4, 5]);
  });

  it("inserts gaps around a middle page", () => {
    expect(pageWindow(10, 20)).toEqual([1, null, 8, 9, 10, 11, 12, null, 20]);
  });

  it("has no leading gap near the start", () => {
    expect(pageWindow(2, 20)).toEqual([1, 2, 3, 4, null, 20]);
  });

  it("has no trailing gap near the end", () => {
    expect(pageWindow(19, 20)).toEqual([1, null, 17, 18, 19, 20]);
  });

  it("handles a single page", () => {
    expect(pageWindow(1, 1)).toEqual([1]);
    expect(pageWindow(1, 0)).toEqual([1]);
  });

  it("never repeats a page number", () => {
    const window = pageWindow(3, 6).filter((p): p is number => p !== null);
    expect(new Set(window).size).toBe(window.length);
  });
});

describe("rangeLabel", () => {
  it("reads naturally", () => {
    expect(rangeLabel(412, { page: 1, pageSize: 50 })).toBe("1–50 of 412");
    expect(rangeLabel(412, { page: 9, pageSize: 50 })).toBe("401–412 of 412");
  });

  it("says so when there is nothing, rather than 1–0 of 0", () => {
    expect(rangeLabel(0, { page: 1, pageSize: 50 })).toBe("No rows");
  });

  it("handles a page past the end without lying about the range", () => {
    expect(rangeLabel(10, { page: 99, pageSize: 50 })).toBe("No rows on page 99");
  });
});
