import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A review-request campaign from /admin/reviews: validated in words, the date
 * range read as India days, and every ask written with one audit row.
 */

const h = vi.hoisted(() => ({
  draft: vi.fn(),
  createMany: vi.fn(async () => ({ count: 2 })),
  audits: [] as Array<{ action: string; reason?: string; metadata?: Record<string, unknown> }>,
  scopes: [] as Array<{ kind: string; refId: string }>,
}));

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/notify/user", () => ({ notifyUsers: vi.fn() }));
vi.mock("@/lib/reviews/requests", () => ({
  AFTER_CLASS_CAMPAIGN: "after-class",
  CAMPAIGN_SCAN: 1000,
  draftReviewCampaign: h.draft,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("../access", () => ({
  AccessDeniedError: class extends Error {},
  isMissingTableError: () => false,
  requireConfirmed: async () => ({ userId: "u-staff", staffId: "st-1", username: "ops", scopes: h.scopes }),
}));
vi.mock("../audit", () => ({
  AuditRequiredError: class extends Error {},
  mutateAs: async (_ctx: unknown, spec: { action: string; reason?: string; metadata?: Record<string, unknown>; run: (tx: unknown) => Promise<unknown> }) => {
    h.audits.push(spec);
    return spec.run({ reviewRequest: { createMany: h.createMany } });
  },
}));

const { runReviewCampaignAction } = await import("../review-actions");

function form(over: Record<string, string> = {}): FormData {
  const f = new FormData();
  const values = { campaign: "dec-2026-dp-cohort", from: "2026-11-01", to: "2026-11-30", reason: "End of term for the DP cohort", ...over };
  for (const [key, value] of Object.entries(values)) f.set(key, value);
  return f;
}

const ROW = { tutorId: "tut-1", recipientId: "stu-1", sessionId: "s-1", campaign: "dec-2026-dp-cohort", status: "pending", token: "t", expiresAt: new Date(), recipientEmail: "a@b.c", requestedById: "u-staff" };

beforeEach(() => {
  vi.clearAllMocks();
  h.audits.length = 0;
  h.scopes = [];
  h.draft.mockResolvedValue({ data: [ROW, { ...ROW, recipientId: "stu-2" }], skipped: [{ reason: "This recipient has already reviewed this tutor.", count: 1 }], scanned: 5 });
});

describe("runReviewCampaignAction", () => {
  it("names what is wrong with a bad label, in words", async () => {
    const shouting = await runReviewCampaignAction(form({ campaign: "Dec Cohort" }));
    expect(shouting).toEqual({ ok: false, error: "Use lower-case letters, digits and hyphens, e.g. dec-2026-dp-cohort." });

    const reserved = await runReviewCampaignAction(form({ campaign: "after-class" }));
    expect(reserved.ok).toBe(false);
    expect(reserved.ok ? "" : reserved.error).toMatch(/automatic after-class asks/);
    expect(h.draft).not.toHaveBeenCalled();
  });

  it("refuses a backwards, oversized or future range before reading anything", async () => {
    expect((await runReviewCampaignAction(form({ from: "2026-11-30", to: "2026-11-01" }))).ok).toBe(false);
    expect((await runReviewCampaignAction(form({ from: "2026-01-01", to: "2026-11-30" }))).ok).toBe(false);
    expect((await runReviewCampaignAction(form({ from: "2099-01-01", to: "2099-01-02" }))).ok).toBe(false);
    expect(h.draft).not.toHaveBeenCalled();
  });

  it("reads the range as India days and writes every ask under one audit row", async () => {
    const result = await runReviewCampaignAction(form());

    expect(result.ok).toBe(true);
    const { from, to, campaign, requestedById } = h.draft.mock.calls[0]![0];
    expect(from.toISOString()).toBe("2026-10-31T18:30:00.000Z");
    expect(to.toISOString()).toBe("2026-11-30T18:30:00.000Z");
    expect({ campaign, requestedById }).toEqual({ campaign: "dec-2026-dp-cohort", requestedById: "u-staff" });

    expect(h.createMany).toHaveBeenCalledWith({ data: expect.arrayContaining([expect.objectContaining({ recipientId: "stu-2" })]) });
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({ action: "review.campaign", reason: "End of term for the DP cohort", metadata: { queued: 2, scanned: 5 } });
    // Says plainly that the click itself emailed nobody.
    expect(result.ok ? result.message : "").toMatch(/Queued 2 .*Nothing has been emailed by this click/);
  });

  it("reads every class for an unscoped operator and only their territory's for a scoped one", async () => {
    await runReviewCampaignAction(form());
    expect(h.draft.mock.calls[0]![0].scope).toBeNull();

    h.scopes = [{ kind: "city", refId: "gurugram" }];
    await runReviewCampaignAction(form());
    expect(JSON.stringify(h.draft.mock.calls[1]![0].scope)).toContain("gurugram");
  });

  it("writes nothing when nobody is eligible, and says why", async () => {
    h.draft.mockResolvedValue({ data: [], skipped: [{ reason: "This recipient has opted out of messages from us.", count: 3 }], scanned: 3 });

    const result = await runReviewCampaignAction(form());

    expect(result).toEqual({
      ok: false,
      error: "Nobody to ask: 3 completed classes in that range, 3 skipped: 3 × This recipient has opted out of messages from us.",
    });
    expect(h.createMany).not.toHaveBeenCalled();
  });
});
