import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * runBulk writes its running totals as it goes (gap 17), so the progress poll
 * has something to read, without that write ever stopping the batch.
 */

const db = vi.hoisted(() => ({
  updates: [] as Array<Record<string, unknown>>,
  failProgress: false,
}));

vi.mock("../access", () => ({
  getStaffContext: async () => ({ staffId: "staff-1" }),
  requireConfirmed: async () => ({ staffId: "staff-1", capabilities: new Set(["leads.manage"]), scopes: [] }),
}));
vi.mock("../audit", () => ({
  mutateAs: async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) =>
    input.run({
      bulkOperation: {
        update: async ({ data }: { data: Record<string, unknown> }) => {
          db.updates.push({ final: true, ...data });
          return data;
        },
      },
    }),
}));
vi.mock("@/lib/db", () => {
  const client = {
    bulkOperation: {
      create: async ({ data }: { data: { undoableUntil: Date } }) => ({ id: "op-1", undoableUntil: data.undoableUntil }),
      update: async ({ data }: { data: Record<string, unknown> }) => {
        if (db.failProgress) throw new Error("connection reset");
        db.updates.push({ ...data });
        return data;
      },
    },
    bulkOperationRow: { create: async () => ({}) },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn({ bulkOperationRow: { create: async () => ({}) } }),
  };
  return { prisma: client, default: client };
});

const { PROGRESS_EVERY, runBulk } = await import("../bulk");

const targets = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ entityType: "ContactLead", entityId: `lead-${index}` }));

/** Every third row fails, so the running totals carry both numbers. */
const apply = async (_tx: unknown, target: { entityId: string }) => {
  if (Number(target.entityId.split("-")[1]) % 3 === 2) throw new Error("This record no longer exists.");
  return { before: { status: "new" }, after: { status: "closed" } };
};

beforeEach(() => {
  db.updates = [];
  db.failProgress = false;
});

describe("runBulk progress", () => {
  it(`writes the running totals every ${PROGRESS_EVERY} rows, then the final ones`, async () => {
    const report = await runBulk({
      surface: "leads",
      action: "lead.status",
      reason: "Closing last week's enquiries",
      targets: targets(60),
      apply,
      capability: "leads.manage",
    });

    expect(db.updates).toEqual([
      { succeeded: 17, failed: 8 },
      { succeeded: 34, failed: 16 },
      { final: true, succeeded: 40, failed: 20, status: "done" },
    ]);
    expect(report.succeeded).toBe(40);
  });

  it("keeps going when a progress write fails", async () => {
    db.failProgress = true;
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const report = await runBulk({
      surface: "leads",
      action: "lead.status",
      reason: "Closing last week's enquiries",
      targets: targets(30),
      apply,
      capability: "leads.manage",
    });

    expect(logged).toHaveBeenCalledWith(expect.stringContaining("op-1"), expect.any(Error));
    logged.mockRestore();
    expect(report.succeeded + report.failed).toBe(30);
    expect(db.updates).toEqual([{ final: true, succeeded: 20, failed: 10, status: "done" }]);
  });
});
