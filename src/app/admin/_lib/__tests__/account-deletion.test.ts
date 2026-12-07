import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  findMany: vi.fn(),
  columnReady: vi.fn(async () => true),
  eraseAccountAs: vi.fn(async () => ({ userId: "x", tutorId: null, redacted: {} })),
}));

vi.mock("@/lib/db", () => ({ prisma: { user: { findMany: h.findMany } } }));
vi.mock("@/lib/admin/schema-ready", () => ({ columnReady: h.columnReady }));
vi.mock("../account-control", () => ({ eraseAccountAs: h.eraseAccountAs }));

const { DELETION_SWEEPER, SWEEP_LIMIT, eraseDueDeletions } = await import("../account-deletion");

const NOW = new Date("2026-12-08T10:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  h.columnReady.mockResolvedValue(true);
});

describe("eraseDueDeletions", () => {
  it("does nothing before the phase14 migration", async () => {
    h.columnReady.mockResolvedValue(false);
    await expect(eraseDueDeletions(NOW)).resolves.toMatchObject({ erased: [], skipped: expect.any(String) });
    expect(h.findMany).not.toHaveBeenCalled();
  });

  it("erases only live accounts whose date has passed, as the scheduler, bounded per tick", async () => {
    h.findMany.mockResolvedValue([
      { id: "u1", deletionRequestedAt: new Date("2026-11-07T00:00:00Z"), deletionScheduledFor: new Date("2026-12-07T00:00:00Z") },
    ]);
    const result = await eraseDueDeletions(NOW);

    const query = h.findMany.mock.calls[0]![0];
    expect(query.where).toEqual({
      deletedAt: null,
      deletionScheduledFor: { lte: NOW },
      staffMember: null,
      roles: { every: { role: { name: "viewer" } } },
    });
    expect(query.take).toBe(SWEEP_LIMIT);
    expect(h.eraseAccountAs).toHaveBeenCalledWith(
      DELETION_SWEEPER,
      expect.objectContaining({ userId: "u1", reason: expect.stringContaining("30-day window ended"), onlyIfDueBy: NOW }),
    );
    // The scheduler is attributed as itself, never as a borrowed person.
    expect(DELETION_SWEEPER.userId.startsWith("env:")).toBe(true);
    expect(result.erased).toEqual(["u1"]);
  });

  it("reports one account that cannot be erased and carries on with the rest", async () => {
    h.findMany.mockResolvedValue([
      { id: "staff", deletionRequestedAt: null, deletionScheduledFor: NOW },
      { id: "u2", deletionRequestedAt: null, deletionScheduledFor: NOW },
    ]);
    h.eraseAccountAs.mockRejectedValueOnce(new Error("staff account"));
    const result = await eraseDueDeletions(NOW);
    expect(result.failed).toEqual([{ userId: "staff", error: "staff account" }]);
    expect(result.erased).toEqual(["u2"]);
  });
});
