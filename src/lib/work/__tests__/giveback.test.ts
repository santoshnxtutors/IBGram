import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The give-back sweep.
 *
 * Three properties, each of which is a real incident if it is wrong:
 *
 *   1. **It returns work to the person it came from.** That is the whole
 *      arrangement; without it "move all work to…" is a transfer with a
 *      misleading label and a colleague works two queues indefinitely.
 *   2. **It never returns work to somebody who is no longer active.** That
 *      would recreate the bug the assignment guards exist to stop — an owner
 *      who never signs in, holding rows that never read as unassigned. So an
 *      expired cover whose original holder has gone simply ends, and the work
 *      stays with the live person already doing it.
 *   3. **It is safe to run twice.** Every update repeats the scan's own
 *      `giveBackAt` condition in its WHERE and clears the stamp, so a second
 *      pass matches nothing rather than bouncing rows between two people — and
 *      a row re-covered in between keeps its new arrangement.
 */

const db = vi.hoisted(() => ({
  lead: { findMany: vi.fn(), updateMany: vi.fn() },
  workItem: { findMany: vi.fn(), updateMany: vi.fn() },
  auditLog: { create: vi.fn() },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));

const { returnTo, runGiveBack } = await import("../giveback");

const NOW = new Date("2026-11-18T10:00:00.000Z");

const ACTIVE = { id: "asha", status: "active" };
const GONE = { id: "asha", status: "offboarded" };

beforeEach(() => {
  vi.clearAllMocks();
  db.lead.findMany.mockResolvedValue([]);
  db.workItem.findMany.mockResolvedValue([]);
  db.lead.updateMany.mockResolvedValue({ count: 1 });
  db.workItem.updateMany.mockResolvedValue({ count: 1 });
  db.auditLog.create.mockResolvedValue({ id: "audit-1" });
});

describe("returnTo", () => {
  it("names the original holder when they are still active", () => {
    expect(returnTo(ACTIVE)).toBe("asha");
  });

  it("names nobody when the original holder has been offboarded or paused", () => {
    expect(returnTo(GONE)).toBeNull();
    expect(returnTo({ id: "asha", status: "paused" })).toBeNull();
  });

  it("names nobody when there was no original holder at all", () => {
    expect(returnTo(null)).toBeNull();
  });
});

describe("returning leads", () => {
  beforeEach(() => {
    db.lead.findMany.mockResolvedValue([
      { id: "lead-1", ownerId: "cover", handedFromId: "asha", handedFrom: ACTIVE },
    ]);
  });

  it("hands the lead back and clears the cover stamp in one write", async () => {
    const result = await runGiveBack(NOW);

    expect(result).toEqual({ scanned: 1, leadsReturned: 1, workReturned: 0, kept: 0, failed: 0 });
    expect(db.lead.updateMany).toHaveBeenCalledWith({
      where: { id: "lead-1", giveBackAt: { not: null, lte: NOW } },
      data: { ownerId: "asha", handedFromId: null, giveBackAt: null },
    });
  });

  it("only looks at rows whose return date has actually passed", async () => {
    await runGiveBack(NOW);
    expect(db.lead.findMany.mock.calls[0]![0].where).toEqual({ giveBackAt: { not: null, lte: NOW } });
  });

  it("records the return against the rule, not against a person", async () => {
    await runGiveBack(NOW);
    const row = db.auditLog.create.mock.calls[0]![0].data;
    expect(row.actorId).toBeNull();
    expect(row.action).toBe("lead.giveback");
    expect(row.entityId).toBe("lead-1");
    expect(row.metadata).toMatchObject({ from: "cover", to: "asha", originalOwnerId: "asha" });
  });

  it("leaves the lead with its covering owner when the original owner has gone", async () => {
    db.lead.findMany.mockResolvedValue([
      { id: "lead-1", ownerId: "cover", handedFromId: "asha", handedFrom: GONE },
    ]);

    const result = await runGiveBack(NOW);

    expect(result).toEqual({ scanned: 1, leadsReturned: 0, workReturned: 0, kept: 1, failed: 0 });
    // No ownerId key at all: the row stays where it is, and only the cover
    // stamp is cleared so the sweep stops reconsidering it.
    expect(db.lead.updateMany.mock.calls[0]![0].data).toEqual({
      handedFromId: null,
      giveBackAt: null,
    });
    expect(db.auditLog.create.mock.calls[0]![0].data.action).toBe("lead.giveback.kept");
    expect(db.auditLog.create.mock.calls[0]![0].data.metadata.originalOwnerStatus).toBe("offboarded");
  });

  it("counts nothing and logs nothing when another pass already took the row", async () => {
    db.lead.updateMany.mockResolvedValue({ count: 0 });

    const result = await runGiveBack(NOW);

    expect(result).toEqual({ scanned: 1, leadsReturned: 0, workReturned: 0, kept: 0, failed: 0 });
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });

  it("finishes the queue even if one audit insert fails", async () => {
    db.lead.findMany.mockResolvedValue([
      { id: "lead-1", ownerId: "cover", handedFromId: "asha", handedFrom: ACTIVE },
      { id: "lead-2", ownerId: "cover", handedFromId: "asha", handedFrom: ACTIVE },
    ]);
    db.auditLog.create.mockRejectedValueOnce(new Error("audit table is wedged"));

    const result = await runGiveBack(NOW);

    expect(result.leadsReturned).toBe(2);
  });
});

describe("returning work items", () => {
  it("hands the item back to its original assignee", async () => {
    db.workItem.findMany.mockResolvedValue([
      { id: "w-1", assigneeId: "cover", handedFromId: "asha", handedFrom: ACTIVE },
    ]);

    const result = await runGiveBack(NOW);

    expect(result).toEqual({ scanned: 1, leadsReturned: 0, workReturned: 1, kept: 0, failed: 0 });
    expect(db.workItem.updateMany).toHaveBeenCalledWith({
      where: { id: "w-1", giveBackAt: { not: null, lte: NOW } },
      data: { assigneeId: "asha", handedFromId: null, giveBackAt: null },
    });
    expect(db.auditLog.create.mock.calls[0]![0].data.action).toBe("work.giveback");
  });

  it("moves leads and work items in the same pass, because a half-returned queue has no owner", async () => {
    db.lead.findMany.mockResolvedValue([
      { id: "lead-1", ownerId: "cover", handedFromId: "asha", handedFrom: ACTIVE },
    ]);
    db.workItem.findMany.mockResolvedValue([
      { id: "w-1", assigneeId: "cover", handedFromId: "asha", handedFrom: ACTIVE },
      { id: "w-2", assigneeId: "cover", handedFromId: "asha", handedFrom: ACTIVE },
    ]);

    const result = await runGiveBack(NOW);

    expect(result).toEqual({ scanned: 3, leadsReturned: 1, workReturned: 2, kept: 0, failed: 0 });
  });
});

describe("one bad row", () => {
  it("returns the rest when one row's write fails, and leaves that row to the next pass", async () => {
    // It runs from the five-minute tick: an exception on one row must not leave
    // every row after it with the covering colleague.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    db.lead.findMany.mockResolvedValue([
      { id: "lead-bad", ownerId: "cover", handedFromId: "asha", handedFrom: ACTIVE },
      { id: "lead-good", ownerId: "cover", handedFromId: "asha", handedFrom: ACTIVE },
    ]);
    db.workItem.findMany.mockResolvedValue([
      { id: "w-1", assigneeId: "cover", handedFromId: "asha", handedFrom: ACTIVE },
    ]);
    db.lead.updateMany.mockRejectedValueOnce(new Error("deadlock detected")).mockResolvedValueOnce({ count: 1 });

    const result = await runGiveBack(NOW);

    expect(result).toEqual({ scanned: 3, leadsReturned: 1, workReturned: 1, kept: 0, failed: 1 });
    expect(db.lead.updateMany).toHaveBeenCalledTimes(2);
    expect(db.workItem.updateMany).toHaveBeenCalledTimes(1);
  });
});

describe("running it twice", () => {
  it("does nothing the second time, because the first cleared every stamp", async () => {
    db.lead.findMany.mockResolvedValueOnce([
      { id: "lead-1", ownerId: "cover", handedFromId: "asha", handedFrom: ACTIVE },
    ]);

    const first = await runGiveBack(NOW);
    const second = await runGiveBack(NOW);

    expect(first.leadsReturned).toBe(1);
    // The second call's findMany falls through to the default empty result,
    // which is exactly what the cleared `giveBackAt` produces in Postgres.
    expect(second).toEqual({ scanned: 0, leadsReturned: 0, workReturned: 0, kept: 0, failed: 0 });
  });

  it("cleans up a stamp left behind with nobody to return to", async () => {
    // Defensive: a row carrying a return date and no original holder cannot
    // arise from `moveAllWorkAction`, but if one ever did it would be
    // reconsidered on every pass forever.
    db.workItem.findMany.mockResolvedValue([
      { id: "w-1", assigneeId: "cover", handedFromId: null, handedFrom: null },
    ]);

    const result = await runGiveBack(NOW);

    expect(result.kept).toBe(1);
    expect(db.workItem.updateMany.mock.calls[0]![0].data.giveBackAt).toBeNull();
  });
});
