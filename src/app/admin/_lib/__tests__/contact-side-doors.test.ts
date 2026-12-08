import { Prisma } from "@prisma/client";
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Contact details are masked below lead, and the reveal (reason, cap, log) is
 * the only way past the mask. These are the three JSON side doors that used to
 * skip it: the lead PATCH echoing the whole row, the tutor-applications GET,
 * and the palette search matching on addresses and digits (a probe oracle).
 */

const state = vi.hoisted(() => ({ contact: false, sql: [] as string[] }));

const LEAD = {
  id: "lead-1",
  name: "Priya Menon",
  email: "priya.menon@gmail.com",
  phone: "+91 98765 43210",
  message: "Need an IB maths tutor",
  status: "new",
  adminNotes: null,
  updatedAt: new Date("2026-11-01T00:00:00.000Z"),
};

vi.mock("../admin-auth", () => ({ requireAdminRequest: () => ({ username: "op" }) }));
vi.mock("../access", () => ({
  canSeeContactDetails: async () => state.contact,
  isResponse: (value: unknown) => value instanceof Response,
  requireCapabilityForApi: async () => ({
    staffId: "staff-op",
    level: state.contact ? "lead" : "operator",
    capabilities: new Set(["people.view", "leads.view", "leads.manage"]),
    scopes: [],
  }),
}));
vi.mock("../audit", () => ({
  mutateAs: async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run({
      contactLead: {
        // Prisma returns the whole row unless a `select` narrows it.
        update: async (args: { select?: Record<string, true> }) =>
          args.select
            ? Object.fromEntries(Object.keys(args.select).map((key) => [key, LEAD[key as keyof typeof LEAD]]))
            : LEAD,
      },
    }),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    tutor: {
      findMany: async (args: { where: { userId: unknown } }) =>
        args.where.userId === null
          ? [{ id: "t-2", displayName: "Old Catalog", slug: "old", email: "old.tutor@yahoo.com", status: "active", approved: true }]
          : [{ id: "t-1", displayName: "New Tutor", phone: "+91 99887 76655", email: "new.tutor@gmail.com", owner: null }],
    },
    teamMember: { findMany: async () => [] },
    savedView: { findMany: async () => [] },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      state.sql.push(Prisma.sql(strings, ...(values as Prisma.Sql[])).sql);
      return [];
    },
  },
}));

const { PATCH } = await import("../../api/leads/[id]/route");
const { GET: applications } = await import("../../api/tutor-applications/route");
const { GET: search } = await import("../../api/search/route");

const req = (url: string, init?: RequestInit) => new Request(url, init) as unknown as NextRequest;

beforeEach(() => {
  state.contact = false;
  state.sql = [];
});

describe("contact details below lead", () => {
  it("a lead PATCH with an empty body returns no email, phone or message", async () => {
    const response = await PATCH(req("http://localhost/admin/api/leads/lead-1/", { method: "PATCH", body: "{}" }), {
      params: Promise.resolve({ id: "lead-1" }),
    });
    const body = JSON.stringify(await response.json());

    expect(response.status).toBe(200);
    expect(body).not.toContain(LEAD.email);
    expect(body).not.toContain("98765");
    expect(body).not.toContain(LEAD.message);
  });

  it("the tutor-applications GET masks every phone and address for a viewer", async () => {
    const body = JSON.stringify(await (await applications(req("http://localhost/admin/api/tutor-applications/"))).json());

    expect(body).not.toContain("new.tutor@gmail.com");
    expect(body).not.toContain("99887");
    expect(body).not.toContain("old.tutor@yahoo.com");
    expect(body).toContain("@gmail.com");
  });

  it("the palette search never matches on an address or digits for a viewer", async () => {
    await search(req("http://localhost/admin/api/search/?q=98765432"));
    await search(req("http://localhost/admin/api/search/?q=priya%40gmail"));

    expect(state.sql.length).toBeGreaterThan(0);
    for (const sql of state.sql) {
      expect(sql).not.toMatch(/email"\) LIKE/);
      expect(sql).not.toContain("regexp_replace");
    }
  });

  it("still matches on both for someone who sees contact details anyway", async () => {
    state.contact = true;
    await search(req("http://localhost/admin/api/search/?q=98765432"));

    expect(state.sql.some((sql) => /email"\) LIKE/.test(sql))).toBe(true);
    expect(state.sql.some((sql) => sql.includes("regexp_replace"))).toBe(true);
  });
});
