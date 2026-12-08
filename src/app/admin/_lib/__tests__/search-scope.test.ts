import { Prisma } from "@prisma/client";
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The palette search answers inside the viewer's territory (audit item 0).
 *
 * The SQL finds name matches across the country; a scoped operator's
 * candidates are then read back through the same `scopeWhere` the ledgers use,
 * so a Mumbai tutor never appears in a Gurgaon operator's results. Owners and
 * other unscoped staff skip that round trip and see every match.
 */

const h = vi.hoisted(() => ({
  scopes: [] as Array<{ kind: string; refId: string }>,
  tutorFindMany: vi.fn(),
  leadFindMany: vi.fn(),
  userFindMany: vi.fn(),
}));

const ROWS: Record<string, Array<Record<string, string | null>>> = {
  Tutor: [
    { id: "t-gurgaon", name: "Priya Gurgaon", email: null, phone: null, status: "active" },
    { id: "t-mumbai", name: "Priya Mumbai", email: null, phone: null, status: "active" },
  ],
  ContactLead: [{ id: "l-mumbai", name: "Priya Lead", email: null, phone: null, status: "new" }],
  User: [],
};

vi.mock("../admin-auth", () => ({ requireAdminRequest: () => ({ username: "op" }) }));
vi.mock("../access", () => ({
  canSeeContactDetails: async () => false,
  isMissingTableError: () => false,
  isResponse: (value: unknown) => value instanceof Response,
  requireCapabilityForApi: async () => ({
    staffId: "staff-op",
    level: "operator",
    capabilities: new Set(["people.view", "leads.view"]),
    scopes: h.scopes,
  }),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    tutor: { findMany: h.tutorFindMany },
    contactLead: { findMany: h.leadFindMany },
    user: { findMany: h.userFindMany },
    teamMember: { findMany: async () => [] },
    savedView: { findMany: async () => [] },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = Prisma.sql(strings, ...(values as Prisma.Sql[])).sql;
      const table = Object.keys(ROWS).find((name) => sql.includes(`FROM "${name}"`));
      return table ? ROWS[table] : [];
    },
  },
}));

const { GET } = await import("../../api/search/route");

const search = async () => {
  const response = await GET(new Request("http://localhost/admin/api/search?q=priya") as unknown as NextRequest);
  const body = (await response.json()) as { records: Array<{ id: string }> };
  return body.records.map((record) => record.id).sort();
};

beforeEach(() => {
  vi.clearAllMocks();
  h.scopes = [];
});

describe("palette search territory", () => {
  it("shows an unscoped viewer every match without a territory read", async () => {
    expect(await search()).toEqual(["l-mumbai", "t-gurgaon", "t-mumbai"]);
    expect(h.tutorFindMany).not.toHaveBeenCalled();
    expect(h.leadFindMany).not.toHaveBeenCalled();
  });

  it("drops matches outside a scoped viewer's city", async () => {
    h.scopes = [{ kind: "city", refId: "gurgaon" }];
    h.tutorFindMany.mockResolvedValue([{ id: "t-gurgaon" }]);
    h.leadFindMany.mockResolvedValue([]);
    expect(await search()).toEqual(["t-gurgaon"]);
    const where = h.tutorFindMany.mock.calls[0]![0].where;
    expect(where.AND[0]).toEqual({ id: { in: ["t-gurgaon", "t-mumbai"] } });
    expect(JSON.stringify(where.AND[1])).toContain("gurgaon");
  });
});
