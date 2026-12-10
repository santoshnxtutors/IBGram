import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The staff-work log lists work items, which are owned records: an "own" or
 * "team" reach narrows it the way it narrows the queue, counts included.
 */

const h = vi.hoisted(() => ({
  viewer: null as Record<string, unknown> | null,
  findMany: vi.fn(),
  count: vi.fn(),
}));

const counter = () => ({ count: vi.fn(async () => 0) });

vi.mock("@/lib/db", () => ({
  prisma: {
    workItem: { findMany: h.findMany, count: h.count },
    activityLog: counter(),
    accessLog: counter(),
    searchLog: counter(),
    exportLog: counter(),
    auditLog: counter(),
    revealLog: counter(),
    exportRequest: counter(),
    automationRun: counter(),
  },
}));
vi.mock("../access", () => ({
  getStaffContext: vi.fn(async () => h.viewer),
  requireConfirmed: vi.fn(),
  isMissingTableError: () => false,
}));
vi.mock("../audit", () => ({
  EXPORT_APPROVAL_THRESHOLD: 500,
  exportNeedsApproval: () => false,
  mutateAs: vi.fn(),
  recordExport: vi.fn(),
}));
vi.mock("../export", () => ({ EXPORT_REQUEST_TTL_DAYS: 7, toCsv: vi.fn() }));

const { loadLogSurface, loadLogsOverview, parseLogFilters } = await import("../logs-admin");

const OWN_CLAUSE = '"assigneeId":{"in":["me"]}';

beforeEach(() => {
  vi.clearAllMocks();
  h.findMany.mockResolvedValue([]);
  h.count.mockResolvedValue(0);
  h.viewer = { staffId: "me", scopes: [], reach: { mode: "own", staffIds: ["me"], teamIds: [] } };
});

describe("the staff-work log", () => {
  it("lists and counts only an 'own' viewer's work, the all-time total too", async () => {
    await loadLogSurface("staff-work", parseLogFilters({}, "staff-work"));

    expect(JSON.stringify(h.findMany.mock.calls[0]![0].where)).toContain(OWN_CLAUSE);
    expect(h.count).toHaveBeenCalledTimes(2);
    for (const [args] of h.count.mock.calls) expect(JSON.stringify(args.where)).toContain(OWN_CLAUSE);
  });

  it("is unnarrowed for someone who sees all records", async () => {
    h.viewer = { staffId: "me", scopes: [], reach: { mode: "all", staffIds: [], teamIds: [] } };
    await loadLogSurface("staff-work", parseLogFilters({}, "staff-work"));

    expect(JSON.stringify(h.findMany.mock.calls[0]![0].where)).not.toContain("assigneeId");
    expect(h.count.mock.calls[1]![0]).toEqual({ where: {} });
  });

  it("counts the overview's work line inside the reach", async () => {
    await loadLogsOverview(7, Date.parse("2026-12-09T10:00:00.000Z"));
    expect(JSON.stringify(h.count.mock.calls[0]![0].where)).toContain(OWN_CLAUSE);
  });

  it("matches nothing for a request with no staff context", async () => {
    h.viewer = null;
    await loadLogSurface("staff-work", parseLogFilters({}, "staff-work"));
    expect(h.count.mock.calls[1]![0]).toEqual({ where: { id: { in: [] } } });
  });
});
