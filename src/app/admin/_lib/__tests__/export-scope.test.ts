import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Exports cover only the exporter's territory (audit item 0): the count that
 * decides whether approval is needed, and the rows in the file, both carry it.
 * No staff context at all exports nothing rather than everything.
 */

const h = vi.hoisted(() => ({
  ctx: null as { staffId: string; scopes: Array<{ kind: string; refId: string }>; capabilities: Set<string> } | null,
  count: vi.fn(),
  findMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: { tutor: { count: h.count, findMany: h.findMany } } }));
vi.mock("../access", () => ({ getStaffContext: vi.fn(async () => h.ctx), requireConfirmed: vi.fn() }));
vi.mock("../audit", () => ({
  EXPORT_APPROVAL_THRESHOLD: 500,
  exportNeedsApproval: () => false,
  mutateAs: vi.fn(),
  recordExport: vi.fn(),
}));

const { countExportRows, fetchExportRows } = await import("../export");

beforeEach(() => {
  vi.clearAllMocks();
  h.count.mockResolvedValue(0);
  h.findMany.mockResolvedValue([]);
});

describe("export territory", () => {
  it("leaves an unscoped exporter's filter alone", async () => {
    h.ctx = { staffId: "owner", scopes: [], capabilities: new Set() };
    await countExportRows("tutors", null);
    expect(h.count).toHaveBeenCalledWith({ where: { deletedAt: null } });
  });

  it("narrows the count and the rows to a scoped exporter's city", async () => {
    h.ctx = { staffId: "op", scopes: [{ kind: "city", refId: "gurgaon" }], capabilities: new Set() };
    await countExportRows("tutors", null);
    await fetchExportRows({ surface: "tutors", filters: null });
    for (const where of [h.count.mock.calls[0]![0].where, h.findMany.mock.calls[0]![0].where]) {
      expect(where.AND[0]).toEqual({ deletedAt: null });
      expect(JSON.stringify(where.AND[1])).toContain('"citySlug":{"in":["gurgaon","gurugram"]}');
    }
  });

  it("exports nothing without a staff context", async () => {
    h.ctx = null;
    await countExportRows("tutors", null);
    expect(h.count).toHaveBeenCalledWith({ where: { AND: [{ deletedAt: null }, { id: { in: [] } }] } });
  });
});
