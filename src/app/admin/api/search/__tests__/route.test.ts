import { readFileSync } from "node:fs";
import path from "node:path";

import { Prisma } from "@prisma/client";
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { escapeLike, lookupPatterns } from "../../../_ui/command-search";

/**
 * ⌘K search (gaps 19, 33, 154): indexed prefix lookups with a scan only on a
 * miss, students linking to their 360 page, and saved views in the results.
 */

type Row = { id: string; name: string | null; email: string | null; phone: string | null; status: string | null };

const state = vi.hoisted(() => ({
  contact: true,
  capabilities: ["people.view", "leads.view"] as string[],
  queries: [] as Array<{ sql: string; values: unknown[] }>,
  answer: (() => []) as (sql: string, values: unknown[]) => unknown[],
  teams: [] as Array<{ teamId: string }>,
  views: [] as unknown[],
  viewWhere: null as unknown,
}));

vi.mock("../../../_lib/admin-auth", () => ({ requireAdminRequest: () => ({ username: "op" }) }));
vi.mock("../../../_lib/access", () => ({
  canSeeContactDetails: async () => state.contact,
  isResponse: (value: unknown) => value instanceof Response,
  requireCapabilityForApi: async () => ({
    staffId: "staff-me",
    level: "lead",
    capabilities: new Set(state.capabilities),
    scopes: [],
  }),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    teamMember: { findMany: async () => state.teams },
    savedView: {
      findMany: async (args: { where: unknown; take?: number }) => {
        state.viewWhere = args.where;
        return state.views.slice(0, args.take);
      },
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = Prisma.sql(strings, ...(values as Prisma.Sql[]));
      state.queries.push({ sql: query.sql, values: query.values });
      return state.answer(query.sql, query.values);
    },
  },
}));

const { GET } = await import("../route");

async function search(q: string) {
  const response = await GET(new Request(`http://localhost/admin/api/search/?q=${encodeURIComponent(q)}`) as unknown as NextRequest);
  expect(response.status).toBe(200);
  return (await response.json()) as {
    views: Array<{ id: string; label: string; href: string; group: string }>;
    records: Array<{ kind: string; id: string; label: string; detail: string; href: string }>;
  };
}

const on = (table: string) => state.queries.filter((query) => query.sql.includes(`FROM "${table}"`));

beforeEach(() => {
  state.contact = true;
  state.capabilities = ["people.view", "leads.view"];
  state.queries = [];
  state.answer = () => [];
  state.teams = [];
  state.views = [];
  state.viewWhere = null;
});

describe("LIKE patterns", () => {
  it("escapes the wildcards and the escape character", () => {
    expect(escapeLike("100%_a\\b")).toBe("100\\%\\_a\\\\b");
  });

  it("is a prefix for the index and a contains for the fallback", () => {
    expect(lookupPatterns(" Priya ", { contact: false, mode: "prefix" })).toEqual({
      text: "priya%",
      email: null,
      phone: null,
    });
    expect(lookupPatterns("Priya", { contact: true, mode: "contains" })).toEqual({
      text: "%priya%",
      email: "%priya%",
      phone: null,
    });
  });

  it("matches a number on its national digits, and never for a viewer who cannot see numbers", () => {
    expect(lookupPatterns("+91 98765 43210", { contact: true, mode: "prefix" }).phone).toBe("9876543210%");
    expect(lookupPatterns("098765 43210", { contact: true, mode: "prefix" }).phone).toBe("9876543210%");
    // A country code normalisePhone does not strip: the index key is the last ten.
    expect(lookupPatterns("+44 7700 900123", { contact: true, mode: "prefix" }).phone).toBe("7700900123%");
    expect(lookupPatterns("+44 7700 900123", { contact: true, mode: "contains" }).phone).toBe("%447700900123%");
    expect(lookupPatterns("+91 98765 43210", { contact: false, mode: "prefix" }).phone).toBeNull();
    // Digits inside a name are a name search.
    expect(lookupPatterns("Priya 98765", { contact: true, mode: "prefix" }).phone).toBeNull();
  });
});

describe("the indexes match the queries", () => {
  it("spells every index expression exactly as the route queries it", () => {
    const migration = readFileSync(
      path.join(process.cwd(), "database", "migrations", "phase15", "030-a3-console-search-indexes.sql"),
      "utf8",
    ).replace(/--.*$/gm, "");
    const expressions = [...migration.matchAll(/ON "\w+"\s+\(\((.+)\) text_pattern_ops\);/g)].map((match) => match[1]);
    expect(expressions).toHaveLength(10);

    // The route aliases its tables and passes the phone column in.
    const route = readFileSync(path.join(process.cwd(), "src", "app", "admin", "api", "search", "route.ts"), "utf8")
      .replace(/\b(u|sp)\./g, "")
      .replace(/\$\{column\}/g, '"phone"');
    for (const expression of expressions) expect(route, `route never queries ${expression}`).toContain(expression);
  });
});

describe("GET /admin/api/search records", () => {
  it("links a student to their 360 page, with the address masked", async () => {
    const student: Row = { id: "user-7", name: "Priya Menon", email: "priya@example.com", phone: null, status: "active" };
    state.answer = (sql) => (sql.includes('FROM "User" u') ? [student] : []);

    const body = await search("priya");
    const record = body.records.find((entry) => entry.kind === "student");

    expect(record?.href).toBe("/admin/students/user-7");
    expect(record?.label).toBe("Priya Menon");
    expect(JSON.stringify(body)).not.toContain("priya@example.com");
  });

  it("asks the index first and scans only the kinds the prefix found nobody in", async () => {
    const tutor: Row = { id: "tutor-1", name: "Priya Shah", email: null, phone: null, status: "active" };
    state.answer = (sql, values) => (sql.includes('FROM "Tutor"') && values.includes("priya%") ? [tutor] : []);

    const body = await search("Priya");

    expect(body.records.map((entry) => entry.id)).toEqual(["tutor-1"]);
    // Tutors: the prefix hit, so no scan.
    expect(on("Tutor")).toHaveLength(1);
    expect(on("Tutor")[0].sql).toContain('lower("displayName") LIKE');
    expect(on("Tutor")[0].values).not.toContain("%priya%");
    // Leads: prefix missed, then one contains scan.
    expect(on("ContactLead").map((query) => query.values)).toEqual([
      ["priya%", "priya%"],
      ["%priya%", "%priya%"],
    ]);
    // Nothing is case-folded by ILIKE, which no lower() index can serve.
    expect(state.queries.some((query) => /ILIKE/.test(query.sql))).toBe(false);
  });

  it("escapes a typed wildcard instead of matching everyone", async () => {
    await search("100%");
    expect(on("Tutor")[0].values).toContain("100\\%%");
  });

  it("probes numbers on the indexed key only for viewers who see numbers", async () => {
    await search("+91 98765 43210");
    expect(on("ContactLead")[0].values).toContain("9876543210%");
    expect(on("ContactLead")[0].sql).toContain("right(regexp_replace(COALESCE(\"phone\", ''), '[^0-9]', '', 'g'), 10) LIKE");

    state.queries = [];
    state.contact = false;
    await search("+91 98765 43210");
    expect(state.queries.some((query) => query.sql.includes("regexp_replace"))).toBe(false);
  });
});

describe("GET /admin/api/search saved views", () => {
  const view = (id: string, staffId: string, surface: string, shared: boolean, ownerTeams: string[]) => ({
    id,
    staffId,
    surface,
    name: `View ${id}`,
    filters: [{ key: "status", op: "is", value: "active" }],
    columns: [],
    sort: null,
    density: "cozy",
    shared,
    staff: { memberships: ownerTeams.map((teamId) => ({ teamId })) },
  });

  it("offers my views and my team's shared views, on surfaces I can open", async () => {
    state.capabilities = ["people.view"];
    state.teams = [{ teamId: "team-a" }];
    state.views = [
      view("own", "staff-me", "tutors", false, []),
      view("team", "staff-mate", "students", true, ["team-a"]),
      view("stranger", "staff-other", "tutors", true, ["team-b"]),
    ];

    const body = await search("");

    expect(body.views.map((entry) => entry.id).sort()).toEqual(["own", "team"]);
    const own = body.views.find((entry) => entry.id === "own");
    expect(own?.href.startsWith("/admin/tutors?")).toBe(true);
    expect(own?.href).toContain("view=own");
    expect(own?.group).toBe("Tutors");
    // No leads.view, money.view or sessions.manage, so those desks are not even asked for.
    expect((state.viewWhere as { surface: { in: string[] } }).surface.in.sort()).toEqual([
      "families",
      "people",
      "students",
      "tutors",
    ]);
  });

  it("keeps my own views when other teams' shared views outnumber them", async () => {
    state.views = [
      ...Array.from({ length: 150 }, (_, i) => view(`stranger-${i}`, "staff-other", "tutors", true, ["team-b"])),
      view("own", "staff-me", "tutors", false, []),
    ];
    expect((await search("")).views.map((entry) => entry.id)).toEqual(["own"]);
  });

  it("ranks views by the query", async () => {
    state.views = [view("own", "staff-me", "tutors", false, [])];
    expect((await search("View own")).views.map((entry) => entry.id)).toEqual(["own"]);
    expect((await search("zzzz")).views).toEqual([]);
  });
});
