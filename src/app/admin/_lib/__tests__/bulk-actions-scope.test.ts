import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Bulk actions stay inside the actor's territory (audit item 0).
 *
 * Both ways a bulk action picks rows are covered: "all matching" compiles the
 * territory into the filter, and ticked ids — which come from the browser — are
 * read back through it, so a crafted id from another city is simply dropped.
 */

const h = vi.hoisted(() => ({
  actor: { staffId: "staff-1", scopes: [] as Array<{ kind: string; refId: string }> },
  findMany: vi.fn(),
  count: vi.fn(),
  runBulk: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    contactLead: { findMany: h.findMany, count: h.count },
    tutor: { findMany: h.findMany, count: h.count },
  },
}));
vi.mock("../access", () => ({
  AccessDeniedError: class AccessDeniedError extends Error {},
  can: vi.fn(async () => true),
  getStaffContext: vi.fn(async () => h.actor),
  isMissingTableError: () => false,
  requireConfirmed: vi.fn(async () => h.actor),
}));
vi.mock("../audit", () => ({ AuditRequiredError: class AuditRequiredError extends Error {} }));
vi.mock("../bulk", () => ({
  BulkRefusedError: class BulkRefusedError extends Error {},
  MAX_BULK_ROWS: 10_000,
  UNDO_WINDOW_DAYS: 7,
  formatWhen: () => "later",
  previewBulk: async (input: { countMatching: (where: Record<string, unknown>) => Promise<number> }) => ({
    affected: await input.countMatching({}),
    describedFilters: [],
  }),
  runBulk: h.runBulk,
  undoBulk: vi.fn(),
}));

const { previewBulkAction, runBulkAction } = await import("../bulk-actions");

const REASON = "Closing the Gurgaon backlog, ticket 4120.";
const GURGAON = [{ kind: "city", refId: "gurgaon" }];

beforeEach(() => {
  vi.clearAllMocks();
  h.actor.scopes = [];
  h.count.mockResolvedValue(3);
  h.runBulk.mockImplementation(async (input: { targets: Array<{ entityId: string }> }) => ({
    operationId: "op-1",
    surface: "leads",
    action: "lead.status",
    totalRows: input.targets.length,
    succeeded: input.targets.length,
    failed: 0,
    status: "completed",
    undoableUntil: new Date("2026-12-15T00:00:00.000Z"),
    rows: [],
  }));
});

describe("bulk actions and territory", () => {
  it("counts every matching row for an unscoped actor", async () => {
    const result = await previewBulkAction({
      action: "lead.status",
      value: "closed",
      selection: { mode: "matching", excluded: [], estimated: 3 },
      reason: REASON,
    });
    expect(result.ok).toBe(true);
    expect(h.count).toHaveBeenCalledWith({ where: {} });
  });

  it("counts only the scoped actor's territory", async () => {
    h.actor.scopes = GURGAON;
    await previewBulkAction({
      action: "lead.status",
      value: "closed",
      selection: { mode: "matching", excluded: [], estimated: 3 },
      reason: REASON,
    });
    const where = JSON.stringify(h.count.mock.calls[0]![0].where);
    expect(where).toContain("/gurgaon/");
  });

  it("drops ticked ids outside the territory before anything runs", async () => {
    h.actor.scopes = GURGAON;
    h.findMany.mockResolvedValue([{ id: "lead-gurgaon" }]);
    const result = await runBulkAction({
      action: "lead.status",
      value: "closed",
      selection: { mode: "ids", ids: ["lead-gurgaon", "lead-mumbai"] },
      reason: REASON,
    });
    expect(result.ok).toBe(true);
    const read = h.findMany.mock.calls[0]![0] as { where: { AND: unknown[] } };
    expect(read.where.AND[0]).toEqual({ id: { in: ["lead-gurgaon", "lead-mumbai"] } });
    expect(h.runBulk.mock.calls[0]![0].targets).toEqual([{ entityType: "ContactLead", entityId: "lead-gurgaon" }]);
  });

  it("refuses when none of the ticked ids are in the territory", async () => {
    h.actor.scopes = GURGAON;
    h.findMany.mockResolvedValue([]);
    const result = await runBulkAction({
      action: "lead.status",
      value: "closed",
      selection: { mode: "ids", ids: ["lead-mumbai"] },
      reason: REASON,
    });
    expect(result).toEqual({ ok: false, error: "Nothing is selected, so there is nothing to change." });
    expect(h.runBulk).not.toHaveBeenCalled();
  });

  it("trusts ticked ids without a round trip for an unscoped actor", async () => {
    const result = await runBulkAction({
      action: "lead.status",
      value: "closed",
      selection: { mode: "ids", ids: ["lead-1", "lead-2"] },
      reason: REASON,
    });
    expect(result.ok).toBe(true);
    expect(h.findMany).not.toHaveBeenCalled();
    expect(h.runBulk.mock.calls[0]![0].targets).toHaveLength(2);
  });
});

/**
 * A tutor's rate is `money.rates`. "Pause every tutor charging over 500" run by
 * someone without it would tell them who charges that, through the row count.
 */
describe("bulk actions and money filters", () => {
  const runOverRate = () =>
    runBulkAction({
      action: "tutor.status",
      value: "paused",
      selection: { mode: "matching", excluded: [], estimated: 1 },
      filters: "hourlyRate:gt:500~status:is:active",
      reason: REASON,
    });

  beforeEach(() => {
    h.findMany.mockResolvedValue([{ id: "tutor-1" }]);
  });

  it("drops a rate filter for an actor without money.rates", async () => {
    Object.assign(h.actor, { capabilities: new Set(["tutors.edit"]) });
    expect((await runOverRate()).ok).toBe(true);
    expect(JSON.stringify(h.findMany.mock.calls[0]![0].where)).not.toContain("hourlyRate");
    expect(h.runBulk.mock.calls[0]![0].filters).toEqual([{ key: "status", op: "is", value: "active" }]);
  });

  it("keeps it for an actor who holds money.rates", async () => {
    Object.assign(h.actor, { capabilities: new Set(["tutors.edit", "money.rates"]) });
    expect((await runOverRate()).ok).toBe(true);
    expect(JSON.stringify(h.findMany.mock.calls[0]![0].where)).toContain('"hourlyRate":{"gt":500}');
    expect(h.runBulk.mock.calls[0]![0].filters).toHaveLength(2);
  });
});
