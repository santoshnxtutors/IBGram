import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The inspector reads a record through the viewer's territory (audit item 0):
 * a Gurgaon operator who pastes a Mumbai lead id gets the same null as a
 * missing row. Staff records are not placed, so they are never narrowed.
 */

const h = vi.hoisted(() => ({
  scopes: [] as Array<{ kind: string; refId: string }>,
  leadFindFirst: vi.fn(),
  leadFindMany: vi.fn(),
  tutorFindFirst: vi.fn(),
  staffFindUnique: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    contactLead: { findFirst: h.leadFindFirst, findMany: h.leadFindMany },
    tutor: { findFirst: h.tutorFindFirst },
    staffMember: { findUnique: h.staffFindUnique },
    // The panel's conversations and payments groups (gap 15); none here.
    thread: { findMany: async () => [] },
    payment: { findMany: async () => [] },
  },
}));
vi.mock("../access", () => ({
  // View capabilities held; change history not, so no audit read is made.
  can: vi.fn(async (capability: string) => capability !== "logs.view"),
  getStaffContext: vi.fn(async () => ({ staffId: "staff-1", scopes: h.scopes })),
  isMissingTableError: () => false,
}));

const { loadInspectorRecord } = await import("../inspector");

const LEAD = {
  id: "lead-1",
  name: "Priya Menon",
  email: "priya@example.com",
  phone: null,
  inquiryType: "home",
  message: "Need an IB maths tutor",
  status: "new",
  sourcePage: "/gurgaon/ib-maths-tutor/",
  ipAddress: null,
  adminNotes: null,
  createdAt: new Date("2026-12-01T00:00:00.000Z"),
  updatedAt: new Date("2026-12-01T00:00:00.000Z"),
};

beforeEach(() => {
  vi.clearAllMocks();
  h.scopes = [];
  h.leadFindMany.mockResolvedValue([]);
});

describe("inspector territory", () => {
  it("reads a lead by id alone for an unscoped viewer", async () => {
    h.leadFindFirst.mockResolvedValue(LEAD);
    const record = await loadInspectorRecord({ surface: "leads", id: "lead-1" });
    expect(record?.id).toBe("lead-1");
    expect(h.leadFindFirst.mock.calls[0]![0].where).toEqual({ id: "lead-1" });
  });

  it("reads through the territory for a scoped viewer, and an outside row is null", async () => {
    h.scopes = [{ kind: "city", refId: "gurgaon" }];
    h.leadFindFirst.mockResolvedValue(null);
    expect(await loadInspectorRecord({ surface: "leads", id: "lead-mumbai" })).toBeNull();
    const where = h.leadFindFirst.mock.calls[0]![0].where;
    expect(where.AND[0]).toEqual({ id: "lead-mumbai" });
    expect(JSON.stringify(where.AND[1])).toContain("/gurgaon/");
  });

  it("narrows a tutor read by the tutor's locations", async () => {
    h.scopes = [{ kind: "city", refId: "gurgaon" }];
    h.tutorFindFirst.mockResolvedValue(null);
    expect(await loadInspectorRecord({ surface: "tutors", id: "tutor-1" })).toBeNull();
    expect(JSON.stringify(h.tutorFindFirst.mock.calls[0]![0].where.AND[1])).toContain('"locations"');
  });

  it("never narrows a staff record", async () => {
    h.scopes = [{ kind: "city", refId: "gurgaon" }];
    h.staffFindUnique.mockResolvedValue(null);
    await loadInspectorRecord({ surface: "people", id: "staff-2" });
    expect(h.staffFindUnique.mock.calls[0]![0].where).toEqual({ id: "staff-2" });
  });
});
