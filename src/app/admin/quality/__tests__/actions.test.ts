import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Recompute all": capability-gated, needs a reason, writes the watermark in
 * an audited transaction, then runs one bounded batch under the staff member.
 */

const calls = vi.hoisted(() => ({
  audits: [] as Array<{ action: string; entityId: unknown; reason: unknown; upsert: unknown }>,
  sweeps: [] as Array<{ take?: number; as?: unknown }>,
}));

const access = vi.hoisted(() => ({
  AccessDeniedError: class AccessDeniedError extends Error {},
  requireConfirmed: vi.fn<(capability: string, reason: string) => Promise<{ staffId: string; userId: string; username: string }>>(
    async () => ({ staffId: "staff-1", userId: "user-1", username: "asha" }),
  ),
}));
vi.mock("../../_lib/access", () => access);

vi.mock("../../_lib/audit", () => ({
  mutateAs: vi.fn(async (_ctx: unknown, input: { action: string; entityId: unknown; reason: unknown; run: (tx: unknown) => Promise<unknown> }) => {
    let upsert: unknown = null;
    await input.run({ siteSetting: { upsert: async (args: unknown) => ((upsert = args), { id: "s-1" }) } });
    calls.audits.push({ action: input.action, entityId: input.entityId, reason: input.reason, upsert });
    return { id: "s-1" };
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const ready = vi.hoisted(() => ({ value: true }));
vi.mock("@/lib/admin/schema-ready", () => ({ tableReady: vi.fn(async () => ready.value) }));
vi.mock("@/lib/quality/sweep", () => ({
  RECOMPUTE_BEFORE_KEY: "quality.recompute_before",
  sweepQualityScores: vi.fn(async (_now: Date, options: { take?: number; as?: unknown }) => {
    calls.sweeps.push(options);
    return { processed: 3, failed: [], skipped: null };
  }),
}));

import { recomputeAllQualityAction } from "../actions";

const form = (reason: string) => {
  const data = new FormData();
  data.set("reason", reason);
  return data;
};

beforeEach(() => {
  calls.audits = [];
  calls.sweeps = [];
  ready.value = true;
  access.requireConfirmed.mockClear();
});

describe("recomputeAllQualityAction", () => {
  it("refuses a missing or short reason before touching anything", async () => {
    const result = await recomputeAllQualityAction(form("redo"));
    expect(result).toEqual({ ok: false, error: "Write a reason of at least 8 characters." });
    expect(access.requireConfirmed).not.toHaveBeenCalled();
    expect(calls.audits).toEqual([]);
  });

  it("gates on tutors.edit, audits the watermark with the reason, and runs one bounded batch as the staff member", async () => {
    const result = await recomputeAllQualityAction(form("Weights changed after the December review."));

    expect(access.requireConfirmed).toHaveBeenCalledWith("tutors.edit", "Weights changed after the December review.");
    expect(calls.audits).toHaveLength(1);
    expect(calls.audits[0]).toMatchObject({
      action: "tutor.quality.recompute_all",
      entityId: "quality.recompute_before",
      reason: "Weights changed after the December review.",
    });
    expect(calls.audits[0]!.upsert).toMatchObject({
      where: { key: "quality.recompute_before" },
      create: { key: "quality.recompute_before", isPublic: false },
    });
    expect(calls.sweeps).toEqual([{ take: 25, as: { staffId: "staff-1", userId: "user-1", username: "asha" } }]);
    expect(result).toEqual({ ok: true, message: expect.stringContaining("3 recomputed just now") });
  });

  it("changes nothing on a database without the quality table", async () => {
    ready.value = false;
    const result = await recomputeAllQualityAction(form("Weights changed after the December review."));
    expect(result.ok).toBe(false);
    expect(calls.audits).toEqual([]);
    expect(calls.sweeps).toEqual([]);
  });
});
