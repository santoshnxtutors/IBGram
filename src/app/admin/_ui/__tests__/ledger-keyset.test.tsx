import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Ledger, type LedgerColumn } from "../ledger";
import {
  KEYSET_THRESHOLD,
  NEWEST_FIRST,
  type KeysetOrder,
  type PagePlan,
  buildHref,
  encodeCursor,
  finishPage,
  parseCursor,
  parsePage,
  planPage,
} from "../ledger-state";

/**
 * Keyset paging (gap 153): past 5,000 rows the default order pages by cursor,
 * never OFFSET, and walking the cursors either way visits every row once.
 */

type Row = Record<string, unknown> & { id: string };

/** Postgres, as far as a keyset plan needs it: OR, equality, lt/gt, orderBy, skip, take. */
function holds(row: Row, where: Record<string, unknown>): boolean {
  if (Array.isArray(where.OR)) return where.OR.some((branch) => holds(row, branch as Record<string, unknown>));
  return Object.entries(where).every(([key, want]) => {
    const have = row[key] instanceof Date ? (row[key] as Date).getTime() : (row[key] as string);
    const value = (v: unknown) => (v instanceof Date ? v.getTime() : (v as string));
    if (want instanceof Date || typeof want === "string") return have === value(want);
    const { lt, gt } = want as { lt?: unknown; gt?: unknown };
    if (lt !== undefined) return have < value(lt);
    return have > value(gt);
  });
}

function query(rows: readonly Row[], plan: PagePlan, fallback: KeysetOrder): Row[] {
  const order =
    plan.orderBy ?? [{ [fallback.field]: fallback.direction }, { id: fallback.idDirection }];
  const sorted = rows.filter((row) => !plan.where || holds(row, plan.where));
  sorted.sort((a, b) => {
    for (const entry of order) {
      const [key, direction] = Object.entries(entry)[0]!;
      const x = a[key] instanceof Date ? (a[key] as Date).getTime() : (a[key] as string);
      const y = b[key] instanceof Date ? (b[key] as Date).getTime() : (b[key] as string);
      if (x !== y) return (x < y ? -1 : 1) * (direction === "desc" ? -1 : 1);
    }
    return 0;
  });
  return sorted.slice(plan.skip, plan.skip + plan.take);
}

/** Just past the threshold, seven rows to a timestamp so ties straddle page boundaries, ids shuffled against time. */
function table(field: string): Row[] {
  const count = KEYSET_THRESHOLD + 10;
  return Array.from({ length: count }, (_, index) => ({
    id: `r${String((index * 7919) % count).padStart(5, "0")}`,
    [field]: new Date(Date.UTC(2026, 0, 1) + Math.floor(index / 7) * 60_000),
  }));
}

function walk(rows: Row[], order: KeysetOrder, perPage: string, start: Record<string, string>, step: "next" | "previous") {
  const pages: string[][] = [];
  let at: Record<string, string> | null = start;
  while (at) {
    const plan = planPage(at, parsePage({ ...at, per: perPage }), order);
    const shown = finishPage(plan, query(rows, plan, order), rows.length, (row) => row[order.field] as Date);
    pages.push(shown.rows.map((row) => row.id));
    const cursor = shown.page.keyset?.[step];
    at = cursor ? { [step === "next" ? "after" : "before"]: cursor } : null;
    if (pages.length > 1_000) throw new Error("the walk never ended");
  }
  return pages;
}

describe("keyset paging", () => {
  for (const order of [NEWEST_FIRST, { field: "scheduledAt", direction: "desc", idDirection: "asc" } as const]) {
    it(`visits every row exactly once, forwards and back (${order.field} ${order.direction}, id ${order.idDirection})`, () => {
      const rows = table(order.field);
      const everyRow = query(rows, { ...planPage({}, { page: 1, pageSize: 50 }, order), take: rows.length }, order).map(
        (row) => row.id,
      );

      const forwards = walk(rows, order, "100", {}, "next");
      expect(forwards.flat()).toEqual(everyRow);
      expect(forwards).toHaveLength(Math.ceil(rows.length / 100));

      // Back from the last page lands on the same pages, the first one included.
      const last = forwards.at(-1)!;
      const lastRow = rows.find((row) => row.id === last[0])!;
      const backwards = walk(rows, order, "100", { before: encodeCursor(lastRow[order.field] as Date, lastRow.id) }, "previous");
      expect(backwards.reverse()).toEqual(forwards.slice(0, -1));
    });
  }

  it("asks for one row past the page, behind the cursor, in the cursor's direction", () => {
    const at = new Date("2026-12-08T10:00:00.000Z");
    const plan = planPage({ before: encodeCursor(at, "ckabc") }, { page: 7, pageSize: 50 }, NEWEST_FIRST);
    expect(plan).toEqual(
      expect.objectContaining({
        skip: 0,
        take: 51,
        page: { page: 1, pageSize: 50 },
        where: { OR: [{ createdAt: { gt: at } }, { createdAt: at, id: { gt: "ckabc" } }] },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
    );
  });

  it("keeps page numbers below the threshold, and offers cursors above it", () => {
    const rows = table("createdAt").slice(0, 60);
    const small = planPage({ page: "2" }, parsePage({ page: "2" }), NEWEST_FIRST);
    expect(finishPage(small, rows.slice(0, 50), KEYSET_THRESHOLD, (row) => row.createdAt as Date).page).toEqual({
      page: 2,
      pageSize: 50,
    });
    const big = finishPage(small, rows.slice(0, 50), KEYSET_THRESHOLD + 1, (row) => row.createdAt as Date);
    expect(big.page.keyset).toEqual({
      previous: encodeCursor(rows[0]!.createdAt as Date, rows[0]!.id),
      next: encodeCursor(rows[49]!.createdAt as Date, rows[49]!.id),
    });
  });

  it("never offsets past the threshold: an operator sort pages through the first 5,000 rows", () => {
    const plan = planPage({ page: "150", after: "1765188000000.ckabc" }, parsePage({ page: "150" }), null);
    expect(plan.cursor).toBeNull();
    expect(plan.where).toBeNull();
    expect(plan.page.page).toBe(KEYSET_THRESHOLD / 50);
    expect(plan.skip).toBe(KEYSET_THRESHOLD - 50);
    expect(finishPage(plan, [], 12_000, () => new Date()).page).toEqual({ page: 100, pageSize: 50, capped: true });
  });

  it("reads only a well-formed cursor", () => {
    expect(parseCursor({ after: "1765188000000.ckabc" })).toEqual({
      at: new Date(1765188000000),
      id: "ckabc",
      direction: "after",
    });
    for (const junk of ["abc", "1.<script>", "1234567890123456.x", "12.", ".abc", `1.${"a".repeat(65)}`]) {
      expect(parseCursor({ after: junk })).toBeNull();
    }
  });

  it("drops the cursor whenever a change resets the page", () => {
    expect(buildHref("/admin/leads", { after: "1.a", f: "x" }, { sort: "-name", page: null })).toBe(
      "/admin/leads?f=x&sort=-name",
    );
    expect(buildHref("/admin/leads", { before: "1.a" }, { inspect: "lead-1" })).toBe(
      "/admin/leads?before=1.a&inspect=lead-1",
    );
  });
});

describe("the pager", () => {
  type Lead = { id: string; name: string };
  const columns: Array<LedgerColumn<Lead>> = [{ key: "name", header: "Name", cell: (row) => row.name }];
  const rows: Lead[] = [
    { id: "a", name: "Priya Menon" },
    { id: "b", name: "Arjun Rao" },
  ];

  it("pages by cursor without page numbers", () => {
    render(
      <Ledger
        caption="Leads"
        columns={columns}
        rows={rows}
        basePath="/admin/leads"
        query={{ f: "status:is:new", after: "5.z" }}
        total={12_000}
        pageState={{ page: 1, pageSize: 50, keyset: { previous: "9.a", next: "8.b" } }}
      />,
    );
    expect(screen.getByText("2 of 12,000")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", "/admin/leads?f=status%3Ais%3Anew");
    expect(screen.getByRole("link", { name: "Previous page" })).toHaveAttribute(
      "href",
      "/admin/leads?before=9.a&f=status%3Ais%3Anew",
    );
    expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute(
      "href",
      "/admin/leads?after=8.b&f=status%3Ais%3Anew",
    );
    expect(screen.queryByRole("link", { name: "1" })).not.toBeInTheDocument();
  });

  it("disables the way back on the first page", () => {
    render(
      <Ledger
        caption="Leads"
        columns={columns}
        rows={rows}
        basePath="/admin/leads"
        query={{}}
        total={12_000}
        pageState={{ page: 1, pageSize: 50, keyset: { previous: null, next: "8.b" } }}
      />,
    );
    expect(screen.queryByRole("link", { name: "Previous page" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "First page" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Next page" })).toBeInTheDocument();
  });

  it("says a sorted list stops at the threshold, and links no page past it", () => {
    render(
      <Ledger
        caption="Leads"
        columns={columns}
        rows={rows}
        basePath="/admin/leads"
        query={{ sort: "name" }}
        total={12_000}
        pageState={{ page: 100, pageSize: 50, capped: true }}
      />,
    );
    expect(screen.getByText(/clear the sort to reach the rest/)).toHaveTextContent("4,951–5,000 of 12,000");
    expect(screen.getByRole("link", { name: "99" })).toBeInTheDocument();
    for (const page of ["101", "240"]) expect(screen.queryByRole("link", { name: page })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Next page" })).not.toBeInTheDocument();
  });
});
