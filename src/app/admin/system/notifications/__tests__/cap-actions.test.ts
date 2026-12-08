import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ unstable_rethrow: vi.fn() }));

/**
 * Moving the platform's hourly email cap.
 *
 * It guards the sending reputation every email depends on, so the write is held
 * to the step-up bar: the capability, a typed reason, the range, and the before
 * and after on the audit row in the same transaction as the setting.
 */

const db = vi.hoisted(() => ({
  siteSetting: { findUnique: vi.fn(), upsert: vi.fn(async () => ({ id: "setting-1" })) },
}));
const h = vi.hoisted(() => ({
  requireConfirmed: vi.fn(async () => ({ staffId: "s1", userId: "u1" })),
  mutateAs: vi.fn(async (_ctx: unknown, input: { run: (tx: unknown) => Promise<unknown> }) => input.run(db)),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("../../../_lib/access", () => ({
  requireConfirmed: h.requireConfirmed,
  AccessDeniedError: class AccessDeniedError extends Error {
    constructor(public reason: string) {
      super(reason);
    }
  },
  isMissingTableError: () => false,
}));
vi.mock("../../../_lib/audit", () => ({ mutateAs: h.mutateAs, AuditRequiredError: class extends Error {} }));

const { setEmailHourlyCapAction } = await import("../cap-actions");
const { EMAIL_HOURLY_CAP_KEY } = await import("@/lib/notifications/types");

const REASON = "Term-start reminders need more room this week";

beforeEach(() => {
  vi.clearAllMocks();
  db.siteSetting.findUnique.mockResolvedValue(null);
});

describe("setEmailHourlyCapAction", () => {
  it("stores the cap with its reason, and audits the before and after with the capability checked", async () => {
    db.siteSetting.findUnique.mockResolvedValue({ value: { perHour: 800 } });

    const result = await setEmailHourlyCapAction(1200, REASON);

    expect(result).toEqual({ ok: true, message: "The hourly cap is now 1,200 emails (was 800)." });
    expect(h.requireConfirmed).toHaveBeenCalledWith("settings.manage", REASON);
    const [, audit] = h.mutateAs.mock.calls[0]! as unknown as [unknown, Record<string, unknown>];
    expect(audit).toMatchObject({
      action: "notifications.email_hourly_cap.set",
      entityId: EMAIL_HOURLY_CAP_KEY,
      reason: REASON,
      before: { perHour: 800 },
      after: { perHour: 1200 },
    });
    expect(db.siteSetting.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: EMAIL_HOURLY_CAP_KEY },
        create: expect.objectContaining({ key: EMAIL_HOURLY_CAP_KEY, isPublic: false }),
        update: { value: expect.objectContaining({ perHour: 1200, reason: REASON }) },
      }),
    );
  });

  it("refuses a cap outside the range, or not a whole number, before touching anything", async () => {
    for (const perHour of [49, 5001, 120.5, Number.NaN]) {
      const result = await setEmailHourlyCapAction(perHour, REASON);
      expect(result.ok).toBe(false);
      expect(!result.ok && result.error).toMatch(/cap must be/);
    }
    expect(h.requireConfirmed).not.toHaveBeenCalled();
    expect(db.siteSetting.upsert).not.toHaveBeenCalled();
  });

  it("refuses a missing reason", async () => {
    const result = await setEmailHourlyCapAction(900, "  more  ");

    expect(!result.ok && result.error).toMatch(/at least 8 characters/);
    expect(db.siteSetting.upsert).not.toHaveBeenCalled();
  });

  it("reports a failed write without changing the cap", async () => {
    h.mutateAs.mockRejectedValueOnce(new Error("connection reset"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await setEmailHourlyCapAction(900, REASON);
    quiet.mockRestore();

    expect(result).toEqual({ ok: false, error: "The cap was not changed: the database could not be written. Try again." });
  });
});
