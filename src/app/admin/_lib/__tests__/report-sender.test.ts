import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  updateMany: vi.fn(),
  findUnique: vi.fn(),
  dueReports: vi.fn(),
  markReportRun: vi.fn(),
  sendMailRaw: vi.fn(),
  scopes: vi.fn(),
  countMatching: vi.fn(),
  owner: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    scheduledReport: { updateMany: h.updateMany },
    savedView: { findUnique: h.findUnique },
    staffScope: { findMany: h.scopes },
    staffMember: { findUnique: h.owner },
    accessRole: { count: async () => 1 },
  },
}));
vi.mock("@/lib/mail", () => ({ sendMailRaw: h.sendMailRaw }));
vi.mock("../access", () => ({ getStaffContext: vi.fn(), isMissingTableError: () => false }));
vi.mock("../audit", () => ({ mutate: vi.fn() }));
vi.mock("../reports", () => ({
  dueReports: h.dueReports,
  markReportRun: h.markReportRun,
  computeNextRun: () => new Date("2099-01-02T02:30:00.000Z"),
}));
vi.mock("../surface-query", () => ({
  countMatching: h.countMatching,
  isQueryableSurface: (key: string) => key === "leads" || key === "tutors",
}));

const { sendDueReports } = await import("../report-sender");

const report = {
  id: "r1",
  staffId: "staff-gurgaon",
  savedViewId: "v1",
  name: "Open leads",
  recipients: ["a@example.com", "b@example.com"],
  nextRunAt: new Date("2099-01-01T02:30:00.000Z"),
};

beforeEach(() => {
  vi.clearAllMocks();
  h.dueReports.mockResolvedValue([report]);
  h.updateMany.mockResolvedValue({ count: 1 });
  h.findUnique.mockResolvedValue({ id: "v1", surface: "leads", filters: [], columns: [], sort: null, density: "cozy" });
  h.sendMailRaw.mockResolvedValue(true);
  h.scopes.mockResolvedValue([]);
  h.countMatching.mockResolvedValue(7);
  // A Manager (L2, standard role) with export given by name: no money access.
  h.owner.mockResolvedValue({
    level: "manager",
    status: "active",
    role: null,
    grants: [{ capability: "data.export", expiresAt: null, effect: "allow" }],
  });
});

describe("sendDueReports", () => {
  it("claims, mails every recipient a count and a link (no rows), and advances", async () => {
    expect(await sendDueReports()).toEqual({ due: 1, sent: 1, failed: 0 });
    expect(h.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ nextRunAt: report.nextRunAt }) }));
    expect(h.sendMailRaw).toHaveBeenCalledTimes(2);
    expect(h.sendMailRaw.mock.calls[0]![0].text).toContain("7 rows");
    expect(h.sendMailRaw.mock.calls[0]![0].text).toContain("/admin/leads");
    expect(h.markReportRun).toHaveBeenCalledWith({ id: "r1", error: null });
  });

  it("counts inside the report owner's territory", async () => {
    const gurgaon = [{ kind: "city", refId: "gurgaon", startedAt: null, endedAt: null }];
    h.scopes.mockResolvedValue(gurgaon);
    await sendDueReports();
    expect(h.scopes).toHaveBeenCalledWith(expect.objectContaining({ where: { staffId: "staff-gurgaon" } }));
    expect(h.countMatching).toHaveBeenCalledWith("leads", null, expect.objectContaining({ scopes: gurgaon }));
  });

  it("drops a money filter the owner no longer holds before it counts", async () => {
    const filters = [
      { key: "hourlyRate", op: "gt", value: "2000" },
      { key: "status", op: "is", value: "active" },
    ];
    h.findUnique.mockResolvedValue({ id: "v1", surface: "tutors", filters, columns: [], sort: "-hourlyRate", density: "cozy" });

    expect(await sendDueReports()).toEqual({ due: 1, sent: 1, failed: 0 });
    const [, filterParam, viewer] = h.countMatching.mock.calls[0]!;
    expect(filterParam).toContain("status");
    expect(filterParam).not.toContain("hourlyRate");
    expect(viewer.capabilities.has("money.rates")).toBe(false);
    expect(h.sendMailRaw.mock.calls[0]![0].text).not.toContain("hourlyRate");
  });

  it("sends nothing once the owner can no longer export, or is not active", async () => {
    h.owner.mockResolvedValueOnce({ level: "manager", status: "active", role: null, grants: [] });
    expect(await sendDueReports()).toEqual({ due: 1, sent: 0, failed: 1 });
    h.owner.mockResolvedValueOnce({
      level: "manager",
      status: "paused",
      role: null,
      grants: [{ capability: "data.export", expiresAt: null, effect: "allow" }],
    });
    expect(await sendDueReports()).toEqual({ due: 1, sent: 0, failed: 1 });

    expect(h.countMatching).not.toHaveBeenCalled();
    expect(h.sendMailRaw).not.toHaveBeenCalled();
    expect(h.markReportRun).toHaveBeenCalledWith({
      id: "r1",
      error: "The report's owner can no longer export, so nothing was sent.",
    });
  });

  it("sends nothing when another tick already claimed it", async () => {
    h.updateMany.mockResolvedValue({ count: 0 });
    expect(await sendDueReports()).toEqual({ due: 1, sent: 0, failed: 0 });
    expect(h.sendMailRaw).not.toHaveBeenCalled();
    expect(h.markReportRun).not.toHaveBeenCalled();
  });

  it("refuses a view on a list it cannot count, rather than mailing 0 rows", async () => {
    h.findUnique.mockResolvedValue({ id: "v1", surface: "families", filters: [], columns: [], sort: null, density: "cozy" });
    expect(await sendDueReports()).toEqual({ due: 1, sent: 0, failed: 1 });
    expect(h.countMatching).not.toHaveBeenCalled();
    expect(h.sendMailRaw).not.toHaveBeenCalled();
    expect(h.markReportRun).toHaveBeenCalledWith({
      id: "r1",
      error: "A scheduled report cannot count the list this view is on, so nothing was sent.",
    });
  });

  it("stores the failure as lastError", async () => {
    h.sendMailRaw.mockResolvedValueOnce(false);
    expect(await sendDueReports()).toEqual({ due: 1, sent: 0, failed: 1 });
    expect(h.markReportRun).toHaveBeenCalledWith({ id: "r1", error: "Could not send to 1 of 2 recipients." });
  });
});
