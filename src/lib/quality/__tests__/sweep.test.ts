import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The quality sweep: never-scored tutors first, then stale ones, one bounded
 * batch per tick, under a system actor, and one bad tutor never stops the rest.
 */

const state = vi.hoisted(() => ({
  never: [] as Array<{ id: string }>,
  stale: [] as Array<{ id: string }>,
  watermark: null as unknown,
  ready: true,
  findManyCalls: [] as Array<{ where: Record<string, unknown>; take: number }>,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    tutor: {
      findMany: vi.fn(async (args: { where: Record<string, unknown>; take: number }) => {
        state.findManyCalls.push(args);
        const notIn = (args.where.id as { notIn?: string[] } | undefined)?.notIn ?? [];
        const pool = (args.where.quality as { is: unknown }).is === null ? state.never : state.stale;
        return pool.filter((row) => !notIn.includes(row.id)).slice(0, args.take);
      }),
      count: vi.fn(async () => state.never.length + state.stale.length),
    },
    siteSetting: {
      findUnique: vi.fn(async () => (state.watermark === null ? null : { value: state.watermark })),
    },
  },
}));

vi.mock("@/lib/admin/schema-ready", () => ({
  tableReady: vi.fn(async () => state.ready),
  columnReady: vi.fn(async () => state.ready),
}));

const quality = vi.hoisted(() => ({
  recomputeQuality: vi.fn<(tutorId: string, as?: { username: string }) => Promise<{ tutorId: string; band: number }>>(
    async (tutorId) => ({ tutorId, band: 4 }),
  ),
}));
vi.mock("@/app/admin/_lib/quality", () => quality);

import { QUALITY_SWEEPER, QUALITY_SWEEP_BATCH, countDueTutors, staleBefore, sweepQualityScores } from "../sweep";

const NOW = new Date("2026-12-08T10:00:00.000Z");
const DAY_AGO = new Date("2026-12-07T10:00:00.000Z");

beforeEach(() => {
  state.never = [];
  state.stale = [];
  state.watermark = null;
  state.ready = true;
  state.findManyCalls = [];
  quality.recomputeQuality.mockClear();
});

describe("staleBefore", () => {
  it("is a day ago, or the last Recompute all when that is later", () => {
    expect(staleBefore(NOW, null)).toEqual(DAY_AGO);
    expect(staleBefore(NOW, new Date("2026-12-01T00:00:00.000Z"))).toEqual(DAY_AGO);
    const pressed = new Date("2026-12-08T09:00:00.000Z");
    expect(staleBefore(NOW, pressed)).toEqual(pressed);
  });
});

describe("sweepQualityScores", () => {
  it("scores never-scored tutors first, then the stalest, as the system actor", async () => {
    state.never = [{ id: "t-new" }];
    state.stale = [{ id: "t-old" }];

    const result = await sweepQualityScores(NOW);

    expect(result).toEqual({ processed: 2, failed: [], skipped: null });
    expect(quality.recomputeQuality.mock.calls.map(([id]) => id)).toEqual(["t-new", "t-old"]);
    expect(quality.recomputeQuality.mock.calls.every(([, as]) => as === QUALITY_SWEEPER)).toBe(true);
    // The stale query asks for scores older than the cutoff, and only for what is left of the batch.
    const staleCall = state.findManyCalls[1]!;
    expect(staleCall.where.quality).toEqual({ is: { computedAt: { lt: DAY_AGO } } });
    expect(staleCall.take).toBe(QUALITY_SWEEP_BATCH - 1);
  });

  it("is bounded: a full batch of never-scored tutors skips the stale query", async () => {
    state.never = Array.from({ length: QUALITY_SWEEP_BATCH + 5 }, (_, i) => ({ id: `t-${i}` }));

    const result = await sweepQualityScores(NOW);

    expect(result.processed).toBe(QUALITY_SWEEP_BATCH);
    expect(state.findManyCalls).toHaveLength(1);
  });

  it("uses the Recompute-all watermark as the cutoff when it is newer than a day", async () => {
    state.watermark = { at: "2026-12-08T09:30:00.000Z" };
    await sweepQualityScores(NOW);
    expect(state.findManyCalls[1]!.where.quality).toEqual({ is: { computedAt: { lt: new Date("2026-12-08T09:30:00.000Z") } } });
  });

  it("reports a tutor that throws, carries on, and leaves it out of the next few batches", async () => {
    state.never = [{ id: "t-bad" }, { id: "t-good" }];
    quality.recomputeQuality.mockRejectedValueOnce(new Error("odd data"));

    const first = await sweepQualityScores(NOW);
    expect(first.processed).toBe(1);
    expect(first.failed).toEqual([{ tutorId: "t-bad", error: "odd data" }]);

    quality.recomputeQuality.mockClear();
    await sweepQualityScores(new Date(NOW.getTime() + 5 * 60 * 1000));
    expect(quality.recomputeQuality.mock.calls.map(([id]) => id)).toEqual(["t-good"]);
  });

  it("does nothing, and says why, when the quality table is not migrated", async () => {
    state.ready = false;
    state.never = [{ id: "t-new" }];

    const result = await sweepQualityScores(NOW);

    expect(result.processed).toBe(0);
    expect(result.skipped).toMatch(/not migrated/);
    expect(quality.recomputeQuality).not.toHaveBeenCalled();
  });

  it("can run a batch under a named staff member and a smaller size", async () => {
    state.never = [{ id: "a" }, { id: "b" }, { id: "c" }];
    const staff = { ...QUALITY_SWEEPER, staffId: "staff-1", userId: "user-1", username: "asha" };

    const result = await sweepQualityScores(NOW, { take: 2, as: staff });

    expect(result.processed).toBe(2);
    expect(quality.recomputeQuality.mock.calls.every(([, as]) => as === staff)).toBe(true);
  });

  it("counts the backlog the board shows", async () => {
    state.never = [{ id: "a" }];
    state.stale = [{ id: "b" }, { id: "c" }];
    expect(await countDueTutors(NOW)).toBe(3);
  });
});
