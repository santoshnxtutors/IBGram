import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The bulk bar's progress poll (gap 17): only your own runs, and the server's clock. */

const state = vi.hoisted(() => ({
  session: true,
  staffId: "staff-1" as string | null,
  where: null as unknown,
  operation: null as unknown,
}));

vi.mock("../../../_lib/admin-auth", () => ({
  requireAdminRequest: () =>
    state.session ? { username: "op" } : Response.json({ error: "Admin session required." }, { status: 401 }),
}));
vi.mock("../../../_lib/access", () => ({
  // The gate answers 404 for no access, like every admin route.
  requireCapabilityForApi: async () =>
    state.staffId ? { staffId: state.staffId } : Response.json({ error: "Not found." }, { status: 404 }),
  isResponse: (value: unknown) => value instanceof Response,
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    bulkOperation: {
      findFirst: async (args: { where: unknown }) => {
        state.where = args.where;
        return state.operation;
      },
    },
  },
}));

const { GET } = await import("../progress/route");

const get = (query = "") =>
  GET(new Request(`http://localhost/admin/api/bulk/progress${query}`) as unknown as NextRequest);

beforeEach(() => {
  state.session = true;
  state.staffId = "staff-1";
  state.where = null;
  state.operation = null;
});

describe("GET /admin/api/bulk/progress", () => {
  it("answers the anchor request with the server's clock", async () => {
    const response = await get();
    const body = (await response.json()) as { now: string; operation: null };

    expect(response.status).toBe(200);
    expect(Number.isNaN(Date.parse(body.now))).toBe(false);
    expect(body.operation).toBeNull();
    expect(state.where).toBeNull();
  });

  it("reads only the caller's own newest run of that action since the anchor", async () => {
    state.operation = { id: "op-1", totalRows: 120, succeeded: 50, failed: 2, status: "running" };
    const since = "2026-12-08T10:00:00.000Z";
    const response = await get(`?action=lead.status&since=${encodeURIComponent(since)}`);

    expect(await response.json()).toEqual(expect.objectContaining({ operation: state.operation }));
    expect(state.where).toEqual({ staffId: "staff-1", action: "lead.status", createdAt: { gte: new Date(since) } });
  });

  it("says what is wrong with a malformed poll", async () => {
    const response = await get("?action=lead.status&since=yesterday");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "`since` must be the ISO time the server gave you." });
  });

  it("refuses without an admin session, and without a live staff record", async () => {
    state.session = false;
    expect((await get()).status).toBe(401);
    state.session = true;
    state.staffId = null;
    expect((await get()).status).toBe(404);
  });

  it("has nothing for the cutover owner, who cannot run bulk actions", async () => {
    state.staffId = "env:owner";
    const response = await get("?action=lead.status&since=2026-12-08T10:00:00.000Z");
    expect(await response.json()).toEqual(expect.objectContaining({ operation: null }));
    expect(state.where).toBeNull();
  });
});
