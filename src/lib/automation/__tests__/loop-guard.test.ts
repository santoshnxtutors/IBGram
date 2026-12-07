import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * Loop detection, against both the chain it was written for and the chain it
 * must survive.
 *
 * The first is a rule that re-triggers itself: three legitimate-looking hops
 * and then a stop. The second is the reason the walk is capped -- corrupt
 * `parentRunId` data is circular, and a guard that hangs while counting is a
 * worse outage than the loop it was counting.
 */

const db = vi.hoisted(() => ({
  automationRun: { findUnique: vi.fn() },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));

const { exceedsHopLimit, nextHop } = await import("@/lib/automation/loop-guard");
const { MAX_HOPS } = await import("@/lib/automation/types");

/** Serve `parentRunId` out of a plain map, the way the table would. */
function chain(parents: Record<string, string | null>): void {
  db.automationRun.findUnique.mockImplementation(
    async ({ where }: { where: { id: string } }) =>
      where.id in parents ? { parentRunId: parents[where.id]! } : null,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("exceedsHopLimit", () => {
  it("allows the hops below the limit and refuses the limit itself", () => {
    expect(exceedsHopLimit(0)).toBe(false);
    expect(exceedsHopLimit(MAX_HOPS - 1)).toBe(false);
    expect(exceedsHopLimit(MAX_HOPS)).toBe(true);
    expect(exceedsHopLimit(MAX_HOPS + 1)).toBe(true);
  });

  it("refuses a hop that is not a number, rather than reading it as room left", () => {
    // `NaN >= 3` is false, so a hop that failed to parse would otherwise look
    // like the start of a fresh chain.
    expect(exceedsHopLimit(Number.NaN)).toBe(true);
    expect(exceedsHopLimit(Number.POSITIVE_INFINITY)).toBe(true);
  });
});

describe("nextHop", () => {
  it("counts a run with no parent as hop 0 and reads nothing", async () => {
    expect(await nextHop(null)).toBe(0);
    expect(db.automationRun.findUnique).not.toHaveBeenCalled();
  });

  it("stops a self-triggering rule at the third hop", async () => {
    // run-1 was started by the scheduler; each run after it was triggered by
    // the one before, which is the shape of a rule firing itself.
    chain({ "run-1": null, "run-2": "run-1", "run-3": "run-2" });

    expect(await nextHop("run-1")).toBe(1);
    expect(await nextHop("run-2")).toBe(2);
    expect(await nextHop("run-3")).toBe(3);

    expect(exceedsHopLimit(await nextHop("run-2"))).toBe(false);
    expect(exceedsHopLimit(await nextHop("run-3"))).toBe(true);
  });

  it("counts a parent that no longer exists, so pruning cannot reset the depth", async () => {
    chain({ "run-2": "pruned-run" });

    expect(await nextHop("run-2")).toBe(2);
  });

  it("terminates on a cyclic parent chain instead of hanging", async () => {
    chain({ a: "b", b: "a" });

    const hop = await nextHop("a");

    expect(hop).toBeGreaterThanOrEqual(MAX_HOPS);
    expect(exceedsHopLimit(hop)).toBe(true);
    // The cap, not the data, is what ended the walk: a fixed number of reads.
    expect(db.automationRun.findUnique).toHaveBeenCalledTimes(hop);
    expect(hop).toBeLessThanOrEqual(10);
  });

  it("terminates on a run that is its own parent", async () => {
    chain({ "run-1": "run-1" });

    expect(exceedsHopLimit(await nextHop("run-1"))).toBe(true);
  });
});
