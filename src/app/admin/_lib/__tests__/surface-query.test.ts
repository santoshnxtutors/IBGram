import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Turning a URL into a page of rows.
 *
 * The properties worth asserting are the ones that make bulk and export
 * trustworthy:
 *
 *   - `total` is a COUNT, never `rows.length`. With a page size of 50,
 *     `rows.length` is 50 however many match, so every "select all N matching"
 *     and every export estimate downstream would be wrong.
 *   - A filter key the surface never published reaches neither `where` nor the
 *     re-serialised link.
 *   - `countMatching` and `idsMatching` re-derive from the filter server-side,
 *     rather than trusting a number the browser sent.
 */

const calls: Array<{ model: string; method: string; args: Record<string, unknown> }> = [];
let rowsToReturn: Array<Record<string, unknown>> = [];
let countToReturn = 0;

function delegate(model: string) {
  return {
    findMany: vi.fn(async (args: Record<string, unknown>) => {
      calls.push({ model, method: "findMany", args });
      const take = typeof args.take === "number" ? args.take : rowsToReturn.length;
      return rowsToReturn.slice(0, take);
    }),
    count: vi.fn(async (args: Record<string, unknown>) => {
      calls.push({ model, method: "count", args });
      return countToReturn;
    }),
  };
}

vi.mock("@/lib/db", () => ({
  prisma: { contactLead: delegate("contactLead"), tutor: delegate("tutor") },
  default: {},
}));

const { querySurface: queryAs, countMatching, idsMatching, isQueryableSurface } = await import(
  "../surface-query"
);

/** An owner: no territory, so nothing is added to the filter. */
const OWNER = { scopes: [] };
const GURGAON = { scopes: [{ kind: "city", refId: "gurgaon" }] };
const querySurface = (key: string, query: Record<string, string>) => queryAs(key, query, OWNER);

beforeEach(() => {
  calls.length = 0;
  rowsToReturn = Array.from({ length: 50 }, (_, index) => ({ id: `lead-${index}` }));
  countToReturn = 4812;
});

const lastCall = (method: string) => [...calls].reverse().find((call) => call.method === method)!;

describe("querySurface", () => {
  it("returns the COUNT as total, not the number of rows on the page", async () => {
    const result = (await querySurface("leads", {}))!;
    expect(result.rows).toHaveLength(50);
    expect(result.total).toBe(4812);
  });

  it("returns null for a surface that cannot be queried", async () => {
    expect(await querySurface("nonsense", {})).toBeNull();
    // `people` is a real surface definition but has no query delegate.
    expect(await querySurface("people", {})).toBeNull();
    expect(await querySurface("__proto__", {})).toBeNull();
  });

  it("compiles a published filter into where, and uses the same where for the count", async () => {
    const result = (await querySurface("leads", { f: "status:is:new" }))!;
    expect(result.filters).toEqual([{ key: "status", op: "is", value: "new" }]);
    expect(lastCall("findMany").args.where).toEqual({ AND: [{ status: "new" }] });
    // The count must use the SAME where, or "select all matching" counts a
    // different set than the table shows.
    expect(lastCall("count").args.where).toEqual(lastCall("findMany").args.where);
  });

  it("drops a filter on a column the surface never published", async () => {
    const result = (await querySurface("leads", { f: "ipAddress:contains:10.~status:is:new" }))!;
    expect(result.filters).toEqual([{ key: "status", op: "is", value: "new" }]);
    expect(JSON.stringify(lastCall("findMany").args.where)).not.toContain("ipAddress");
    // The link carried back to the page is the filter that was APPLIED, so a
    // copied URL cannot promise a narrowing that never happened.
    expect(result.filterParam).toBe("status:is:new");
  });

  it("refuses a sort key the surface did not publish and falls back to the default order", async () => {
    await querySurface("leads", { sort: "adminNotes" });
    // `id` last makes the order total, which keyset paging needs.
    expect(lastCall("findMany").args.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
  });

  it("honours a published multi-column sort in order", async () => {
    await querySurface("leads", { sort: "-createdAt,name" });
    expect(lastCall("findMany").args.orderBy).toEqual([{ createdAt: "desc" }, { name: "asc" }]);
  });

  it("pages with skip and take", async () => {
    await querySurface("leads", { page: "3", per: "25" });
    expect(lastCall("findMany").args.skip).toBe(50);
    expect(lastCall("findMany").args.take).toBe(25);
  });

  it("pages past the keyset threshold by cursor, never OFFSET (gap 153)", async () => {
    countToReturn = 12_000;
    const at = new Date("2026-12-08T10:00:00.000Z");
    rowsToReturn = Array.from({ length: 51 }, (_, index) => ({ id: `lead-${index}`, createdAt: at }));
    const result = (await querySurface("leads", { f: "status:is:new", after: `${at.getTime()}.lead-x` }))!;

    expect(lastCall("findMany").args).toEqual(
      expect.objectContaining({
        where: {
          AND: [{ AND: [{ status: "new" }] }, { OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: "lead-x" } }] }],
        },
        skip: 0,
        take: 51,
      }),
    );
    // The count is of the filter, not of the rows past the cursor.
    expect(lastCall("count").args.where).toEqual({ AND: [{ status: "new" }] });
    expect(result.rows).toHaveLength(50);
    expect(result.page.keyset).toEqual({ previous: `${at.getTime()}.lead-0`, next: `${at.getTime()}.lead-49` });
  });

  it("never issues a blanket select", async () => {
    await querySurface("leads", {});
    const select = lastCall("findMany").args.select as Record<string, boolean>;
    expect(select).toBeTruthy();
    expect(select.id).toBe(true);
    // Columns that exist on ContactLead but are not for the table must not be
    // loaded: `message` is long and `ipAddress` is sensitive.
    expect(select.ipAddress).toBeUndefined();
    expect(select.message).toBeUndefined();
    expect(select.adminNotes).toBeUndefined();
  });

  it("flags a PII filter so the export gate can see it", async () => {
    expect((await querySurface("leads", { f: "status:is:new" }))!.containsPii).toBe(false);
    expect((await querySurface("leads", { f: "phone:contains:98765" }))!.containsPii).toBe(true);
  });

  it("describes the applied filters in words", async () => {
    const result = (await querySurface("leads", { f: "status:is:new" }))!;
    expect(result.describedFilters).toEqual(["Status is New"]);
  });
});

describe("territory scope", () => {
  it("ANDs a scoped viewer's territory into the rows and the count they are shown", async () => {
    await queryAs("leads", { f: "status:is:new" }, GURGAON);
    for (const method of ["findMany", "count"]) {
      const where = lastCall(method).args.where as { AND: unknown[] };
      expect(where.AND[0]).toEqual({ AND: [{ status: "new" }] });
      expect(JSON.stringify(where.AND[1])).toContain("/gurgaon/");
    }
  });

  it("scopes select-all and its count the same way, so bulk cannot reach past the table", async () => {
    await countMatching("leads", null, GURGAON);
    expect(JSON.stringify(lastCall("count").args.where)).toContain("/gurgaon/");
    await idsMatching("leads", null, { viewer: GURGAON });
    expect(JSON.stringify(lastCall("findMany").args.where)).toContain("/gurgaon/");
  });

  it("leaves the filter untouched for an unscoped viewer", async () => {
    await queryAs("leads", { f: "status:is:new" }, OWNER);
    expect(lastCall("count").args.where).toEqual({ AND: [{ status: "new" }] });
  });

  it("never counts a soft-deleted tutor", async () => {
    await countMatching("tutors", null, OWNER);
    expect(lastCall("count").args.where).toEqual({ deletedAt: null });
  });
});

describe("money fields need the capability", () => {
  // A tutor's hourly rate is `money.rates`. Filtering or sorting on it answers
  // "who charges more than 500" as surely as a Rate column would.
  const NO_MONEY = { scopes: [], capabilities: new Set<string>(["people.view"]) };
  const RATES = { scopes: [], capabilities: new Set<string>(["people.view", "money.rates"]) };

  it("drops a rate filter and a rate sort for a viewer without money.rates", async () => {
    const result = (await queryAs("tutors", { f: "hourlyRate:gt:500~status:is:active", sort: "-hourlyRate" }, NO_MONEY))!;
    expect(result.filters).toEqual([{ key: "status", op: "is", value: "active" }]);
    expect(result.filterParam).toBe("status:is:active");
    expect(result.sort).toEqual([]);
    for (const method of ["findMany", "count"]) {
      expect(JSON.stringify(lastCall(method).args)).not.toContain("hourlyRate");
    }
  });

  it("keeps both for a viewer who holds money.rates", async () => {
    const result = (await queryAs("tutors", { f: "hourlyRate:gt:500", sort: "-hourlyRate" }, RATES))!;
    expect(result.filters).toEqual([{ key: "hourlyRate", op: "gt", value: "500" }]);
    expect(result.sort).toEqual([{ key: "hourlyRate", direction: "desc" }]);
    expect(JSON.stringify(lastCall("count").args.where)).toContain('"hourlyRate":{"gt":500}');
  });

  it("drops it from select-all and its count too, so a bulk preview cannot leak it", async () => {
    await countMatching("tutors", "hourlyRate:gt:500", NO_MONEY);
    expect(JSON.stringify(lastCall("count").args.where)).not.toContain("hourlyRate");
    await idsMatching("tutors", "hourlyRate:gt:500", { viewer: NO_MONEY });
    expect(JSON.stringify(lastCall("findMany").args.where)).not.toContain("hourlyRate");
    await countMatching("tutors", "hourlyRate:gt:500", RATES);
    expect(JSON.stringify(lastCall("count").args.where)).toContain("hourlyRate");
  });
});

describe("countMatching", () => {
  it("re-derives the count from the filter rather than trusting a caller", async () => {
    countToReturn = 1204;
    expect(await countMatching("leads", "status:is:new")).toBe(1204);
    expect(lastCall("count").args.where).toEqual({ AND: [{ status: "new" }] });
  });

  it("ignores an unpublished key in the filter it was handed", async () => {
    await countMatching("leads", "ipAddress:contains:10.");
    expect(lastCall("count").args.where).toEqual({});
  });

  it("is zero for a surface that cannot be queried", async () => {
    expect(await countMatching("people", "status:is:active")).toBe(0);
    expect(await countMatching("nonsense", null)).toBe(0);
  });
});

describe("idsMatching", () => {
  it("returns the ids and reports no truncation under the cap", async () => {
    rowsToReturn = Array.from({ length: 5 }, (_, index) => ({ id: `lead-${index}` }));
    const result = await idsMatching("leads", "status:is:new", { limit: 10 });
    expect(result.ids).toHaveLength(5);
    expect(result.truncated).toBe(false);
  });

  it("asks for limit + 1 so 'there was more' is distinguishable from 'exactly limit'", async () => {
    rowsToReturn = Array.from({ length: 11 }, (_, index) => ({ id: `lead-${index}` }));
    const result = await idsMatching("leads", null, { limit: 10 });
    expect(lastCall("findMany").args.take).toBe(11);
    expect(result.ids).toHaveLength(10);
    expect(result.truncated).toBe(true);
  });

  it("removes the rows the operator excluded from a select-all", async () => {
    rowsToReturn = ["a", "b", "c", "d"].map((id) => ({ id }));
    const result = await idsMatching("leads", null, { limit: 10, excluded: ["b", "d"] });
    expect(result.ids).toEqual(["a", "c"]);
  });
});

describe("isQueryableSurface", () => {
  it("is true only for surfaces with a delegate", () => {
    expect(isQueryableSurface("leads")).toBe(true);
    expect(isQueryableSurface("tutors")).toBe(true);
    expect(isQueryableSurface("people")).toBe(false);
    expect(isQueryableSurface("__proto__")).toBe(false);
  });
});
