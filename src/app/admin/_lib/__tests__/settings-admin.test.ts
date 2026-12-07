import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_POLICY } from "@/lib/sessions/cancellation";
import { SETTINGS_KEYS } from "@/lib/settings/types";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

/**
 * Changing a setting.
 *
 * The cancellation group decides what a family is charged, so the failures
 * worth a test are the ones that move money quietly:
 *
 *   1. **A reason, always.** `requireConfirmed` is the only thing that puts a
 *      sentence on the audit row, and it is what a fee change is answerable by
 *      six months later.
 *   2. **Validation server-side.** A 5000% late fee must not reach the
 *      database because somebody posted past the form.
 *   3. **Compare-and-swap in the `where`.** Two operators with the page open
 *      is ordinary, and a lost update here silently restores a fee somebody
 *      deliberately changed. The guard is a condition on the UPDATE, never an
 *      `if` around it — an `if` races.
 *   4. **The audit row is written in the same transaction as the change.**
 *      `mutateAs` is what guarantees it, so the test asserts the save goes
 *      through it rather than touching `prisma` directly.
 *   5. **Nothing throws.** A thrown server action reaches the browser as an
 *      opaque digest, and an operator who cannot tell whether a fee saved
 *      saves it again.
 */

const db = vi.hoisted(() => ({
  siteSetting: { findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
}));

const h = vi.hoisted(() => ({
  mutateAs: vi.fn(),
  requireConfirmed: vi.fn(),
  AccessDeniedError: class extends Error {
    constructor(
      readonly capability: string,
      readonly reason: string,
    ) {
      super(`Access denied: ${capability} (${reason})`);
    }
  },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("../audit", () => ({ mutateAs: h.mutateAs, AuditRequiredError: class extends Error {} }));
vi.mock("../access", () => ({
  requireConfirmed: h.requireConfirmed,
  AccessDeniedError: h.AccessDeniedError,
  isMissingTableError: (e: unknown) => (e as { code?: string })?.code === "P2021",
}));

const { saveSettingsAction } = await import("../settings-admin");

const CTX = { staffId: "s1", userId: "u1", username: "ops", level: "owner" };
const REASON = "Board approved the lower late fee";
const VERSION = "2026-04-01T09:00:00.000Z";

/** Run whatever `mutateAs` was handed, against a fake transaction client. */
function runMutation() {
  const input = h.mutateAs.mock.calls.at(-1)?.[1];
  return input.run(db);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.requireConfirmed.mockImplementation(async (_cap: string, reason: string) => {
    if (!reason || reason.trim().length < 8) {
      throw new h.AccessDeniedError("settings.manage", "no-reason");
    }
    return CTX;
  });
  h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => unknown }) =>
    input.run(db),
  );
  db.siteSetting.findUnique.mockResolvedValue(null);
  db.siteSetting.updateMany.mockResolvedValue({ count: 1 });
  db.siteSetting.create.mockResolvedValue({ id: "row1" });
});

describe("a reason is not optional", () => {
  it.each([["", "empty"], ["   ", "whitespace"], ["  cheaper  ", "seven characters once trimmed"]])(
    "refuses %j (%s) and writes nothing",
    async (reason) => {
      const result = await saveSettingsAction({
        group: "cancellation",
        value: DEFAULT_POLICY,
        reason,
        expectedVersion: VERSION,
      });
      expect(result.ok).toBe(false);
      expect(db.siteSetting.updateMany).not.toHaveBeenCalled();
      expect(db.siteSetting.create).not.toHaveBeenCalled();
    },
  );

  it("says what to do about it rather than 'something went wrong'", async () => {
    const result = await saveSettingsAction({
      group: "cancellation",
      value: DEFAULT_POLICY,
      reason: "",
      expectedVersion: VERSION,
    });
    expect(result.ok ? "" : result.error).toMatch(/at least 8 characters/);
  });
});

describe("validation happens here, not in the form", () => {
  it.each([
    ["a 5000% late fee", { ...DEFAULT_POLICY, lateFeePercent: 5000 }],
    ["a negative no-show fee", { ...DEFAULT_POLICY, noShowFeePercent: -10 }],
    ["a fee as a string", { ...DEFAULT_POLICY, lateFeePercent: "40" }],
    ["a notice period of a year", { ...DEFAULT_POLICY, freeHours: 9000 }],
  ])("refuses %s", async (_label, value) => {
    const result = await saveSettingsAction({
      group: "cancellation",
      value,
      reason: REASON,
      expectedVersion: VERSION,
    });
    expect(result.ok).toBe(false);
    expect(db.siteSetting.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a group nobody declared", async () => {
    const result = await saveSettingsAction({
      group: "tutorPayRates",
      value: {},
      reason: REASON,
      expectedVersion: null,
    });
    expect(result.ok).toBe(false);
    expect(h.mutateAs).not.toHaveBeenCalled();
  });

  it("accepts a valid change and stores exactly the narrowed shape", async () => {
    const value = { freeHours: 12, lateFeePercent: 40, noShowFeePercent: 80, consumesSession: false };
    const result = await saveSettingsAction({
      group: "cancellation",
      value: { ...value, somethingElse: "ignored" },
      reason: REASON,
      expectedVersion: VERSION,
    });

    expect(result.ok).toBe(true);
    expect(db.siteSetting.updateMany).toHaveBeenCalledWith({
      where: { key: SETTINGS_KEYS.cancellation, updatedAt: new Date(VERSION) },
      data: { value },
    });
  });
});

describe("the guard is in the where, not around it", () => {
  it("carries the expected version as an UPDATE condition", async () => {
    await saveSettingsAction({
      group: "cancellation",
      value: DEFAULT_POLICY,
      reason: REASON,
      expectedVersion: VERSION,
    });
    const where = db.siteSetting.updateMany.mock.calls[0][0].where;
    expect(where.updatedAt).toEqual(new Date(VERSION));
    expect(where.key).toBe(SETTINGS_KEYS.cancellation);
  });

  it("refuses when somebody else saved first, and says so", async () => {
    db.siteSetting.updateMany.mockResolvedValue({ count: 0 });
    // `mutateAs` rolls back on a throw; the real one does it by transaction.
    h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => unknown }) =>
      input.run(db),
    );

    const result = await saveSettingsAction({
      group: "cancellation",
      value: DEFAULT_POLICY,
      reason: REASON,
      expectedVersion: VERSION,
    });
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toMatch(/Somebody else saved this group/);
  });

  it("creates the row when there is none, and refuses if one appeared meanwhile", async () => {
    await saveSettingsAction({
      group: "cancellation",
      value: DEFAULT_POLICY,
      reason: REASON,
      expectedVersion: null,
    });
    expect(db.siteSetting.create).toHaveBeenCalledWith({
      data: { key: SETTINGS_KEYS.cancellation, value: DEFAULT_POLICY, isPublic: false },
      select: { id: true },
    });

    vi.clearAllMocks();
    h.requireConfirmed.mockResolvedValue(CTX);
    h.mutateAs.mockImplementation(async (_ctx: unknown, input: { run: (tx: unknown) => unknown }) =>
      input.run(db),
    );
    // The unique index on `key` is what refuses it — no "does it exist?" read
    // before the insert, because that read is the racy shape.
    db.siteSetting.create.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));

    const result = await saveSettingsAction({
      group: "cancellation",
      value: DEFAULT_POLICY,
      reason: REASON,
      expectedVersion: null,
    });
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toMatch(/Somebody else saved this group/);
    expect(db.siteSetting.findUnique).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { key: SETTINGS_KEYS.cancellation }, select: { id: true } }),
    );
  });
});

describe("the audit row rides with the change", () => {
  it("goes through mutateAs, with the reason and the group on it", async () => {
    await saveSettingsAction({
      group: "cancellation",
      value: DEFAULT_POLICY,
      reason: REASON,
      expectedVersion: VERSION,
    });
    const [ctx, input] = h.mutateAs.mock.calls[0];
    expect(ctx).toBe(CTX);
    expect(input.action).toBe("settings.cancellation.save");
    expect(input.entityType).toBe("SiteSetting");
    expect(input.entityId).toBe(SETTINGS_KEYS.cancellation);
    expect(input.reason).toBe(REASON);
    expect(input.after).toEqual(DEFAULT_POLICY);
  });

  it("never writes outside it", async () => {
    // Nothing in the action may touch the database except inside `run`.
    h.mutateAs.mockResolvedValue({ id: "x" });
    await saveSettingsAction({
      group: "cancellation",
      value: DEFAULT_POLICY,
      reason: REASON,
      expectedVersion: VERSION,
    });
    expect(db.siteSetting.updateMany).not.toHaveBeenCalled();
    expect(db.siteSetting.create).not.toHaveBeenCalled();

    // …and the mutation it handed over is the one that writes.
    await runMutation();
    expect(db.siteSetting.updateMany).toHaveBeenCalledTimes(1);
  });
});

describe("nothing throws", () => {
  it("an unmigrated environment gets a sentence, not a digest", async () => {
    h.mutateAs.mockRejectedValue(Object.assign(new Error("no table"), { code: "P2021" }));
    const result = await saveSettingsAction({
      group: "cancellation",
      value: DEFAULT_POLICY,
      reason: REASON,
      expectedVersion: VERSION,
    });
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error).toMatch(/SiteSetting table/);
  });

  it("an unreadable version reads as a conflict rather than a crash", async () => {
    const result = await saveSettingsAction({
      group: "cancellation",
      value: DEFAULT_POLICY,
      reason: REASON,
      expectedVersion: "not-a-date",
    });
    expect(result.ok).toBe(false);
    expect(db.siteSetting.updateMany).not.toHaveBeenCalled();
  });
});

describe("maintenance mode says how to get back in", () => {
  it("names the console and the row, on the way ON", async () => {
    const result = await saveSettingsAction({
      group: "maintenance",
      value: { on: true, message: "Back at 7pm.", until: "7pm IST" },
      reason: "Database upgrade window",
      expectedVersion: VERSION,
    });
    expect(result.ok).toBe(true);
    const message = result.ok ? result.message : "";
    expect(message).toMatch(/\/admin/);
    expect(message).toMatch(/settings\.maintenance/);
  });
});
