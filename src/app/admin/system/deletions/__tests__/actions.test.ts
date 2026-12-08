// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Items 26 and 28: staff delete an account with the same 30-day window a
 * self-service deletion has, instead of the old hard delete. The account is
 * suspended while it waits, and a cancel puts it back exactly as it was.
 */

const h = vi.hoisted(() => {
  class AccessDeniedError extends Error {}
  const state = {
    user: null as Record<string, unknown> | null,
    scheduledRow: null as { metadata: unknown } | null,
    updateCount: 1,
    audits: [] as Array<Record<string, unknown>>,
    writes: [] as Array<{ model: string; args: Record<string, unknown> }>,
  };
  const write = (model: string, result: () => unknown) =>
    vi.fn(async (args: Record<string, unknown>) => {
      state.writes.push({ model, args });
      return result();
    });
  const tx = {
    user: {
      updateMany: write("user", () => ({ count: state.updateCount })),
      findUnique: vi.fn(async () => state.user),
    },
    session: { updateMany: write("session", () => ({ count: 3 })) },
    refreshToken: { updateMany: write("refreshToken", () => ({ count: 1 })) },
    auditLog: { findFirst: vi.fn(async () => state.scheduledRow) },
  };
  return {
    state,
    tx,
    AccessDeniedError,
    requireConfirmed: vi.fn(async () => ({ staffId: "staff-1", userId: "user-staff", username: "asha", level: "owner" })),
    restoreTutorAction: vi.fn(async () => ({ ok: true as const, message: "Restored at /tutor/priya-sharma/." })),
    revalidatePath: vi.fn(),
  };
});

vi.mock("@/lib/db", () => ({ prisma: { user: { findUnique: vi.fn(async () => h.state.user) } } }));
vi.mock("@/lib/admin/schema-ready", () => ({ columnReady: async () => true, PHASE14_PENDING: "phase14 pending" }));
vi.mock("next/cache", () => ({ revalidatePath: h.revalidatePath }));
vi.mock("@/app/admin/_lib/access", () => ({ AccessDeniedError: h.AccessDeniedError, requireConfirmed: h.requireConfirmed }));
vi.mock("@/app/admin/_lib/account-actions", () => ({ restoreTutorAction: h.restoreTutorAction }));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: vi.fn(async (_ctx: unknown, input: Record<string, unknown> & { run: (client: unknown) => Promise<unknown> }) => {
    const result = await input.run(h.tx);
    h.state.audits.push(input);
    return result;
  }),
}));

const { cancelScheduledDeletionAction, restoreDeletedTutorAction, scheduleAccountDeletionAction } = await import("../actions");

const REASON = "Parent asked us to close the account by phone.";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const student = (overrides: Record<string, unknown> = {}) => ({
  status: "active",
  deletedAt: null,
  deletionScheduledFor: null,
  staffMember: null,
  roles: [{ role: { name: "viewer" } }],
  tutorProfile: null,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.state.user = student();
  h.state.scheduledRow = null;
  h.state.updateCount = 1;
  h.state.audits = [];
  h.state.writes = [];
});

describe("scheduleAccountDeletionAction", () => {
  it("schedules erasure in 30 days, suspends an active account and signs it out", async () => {
    const before = Date.now();
    const result = await scheduleAccountDeletionAction(form({ userId: "u-1", reason: REASON }));

    expect(result).toMatchObject({ ok: true, message: expect.stringMatching(/cannot sign in/) });
    const update = h.state.writes.find((entry) => entry.model === "user")!.args as {
      where: unknown;
      data: { deletionRequestedAt: Date; deletionScheduledFor: Date; status?: string };
    };
    expect(update.where).toEqual({ id: "u-1", deletedAt: null, deletionScheduledFor: null });
    expect(update.data.status).toBe("suspended");
    const days = (update.data.deletionScheduledFor.getTime() - update.data.deletionRequestedAt.getTime()) / 86_400_000;
    expect(days).toBe(30);
    expect(update.data.deletionRequestedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(h.state.writes.map((entry) => entry.model)).toEqual(["user", "session", "refreshToken"]);
    expect(h.state.audits[0]).toMatchObject({
      action: "account.deletion_scheduled",
      reason: REASON,
      metadata: { by: "staff", suspendedByDeletion: true },
    });
  });

  it("leaves an already paused account's status alone, and says so on the audit row", async () => {
    h.state.user = student({ status: "suspended" });
    await scheduleAccountDeletionAction(form({ userId: "u-1", reason: REASON }));
    const update = h.state.writes.find((entry) => entry.model === "user")!.args as { data: Record<string, unknown> };
    expect(update.data).not.toHaveProperty("status");
    expect(h.state.audits[0]).toMatchObject({ metadata: { suspendedByDeletion: false } });
  });

  it("refuses a live tutor profile, a staff login, a deleted account and a second schedule, writing nothing", async () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ tutorProfile: { id: "t-1", deletedAt: null } }, /tutor profile/],
      [{ staffMember: { id: "s-1" } }, /staff login/],
      [{ roles: [{ role: { name: "admin" } }] }, /staff login/],
      [{ deletedAt: new Date("2026-11-01") }, /already deleted/],
      [{ deletionScheduledFor: new Date("2027-01-01") }, /already scheduled/],
    ];
    for (const [overrides, message] of cases) {
      h.state.user = student(overrides);
      expect(await scheduleAccountDeletionAction(form({ userId: "u-1", reason: REASON }))).toMatchObject({ ok: false, error: expect.stringMatching(message) });
    }
    expect(h.state.writes).toEqual([]);
    expect(h.state.audits).toEqual([]);
  });

  it("answers a missing capability with a message, not an opaque crash", async () => {
    h.requireConfirmed.mockRejectedValueOnce(Object.assign(new Error("nf"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" }));
    expect(await scheduleAccountDeletionAction(form({ userId: "u-1", reason: REASON }))).toEqual({ ok: false, error: "You do not have access to do that." });
  });

  it("needs a reason", async () => {
    expect(await scheduleAccountDeletionAction(form({ userId: "u-1", reason: "bye" }))).toEqual({ ok: false, error: "Write a reason of at least 8 characters." });
  });
});

describe("cancelScheduledDeletionAction", () => {
  it("makes the account active again when the deletion suspended it", async () => {
    h.state.user = { status: "suspended", deletedAt: null, deletionScheduledFor: new Date("2027-01-01") };
    h.state.scheduledRow = { metadata: { by: "staff", suspendedByDeletion: true } };

    const result = await cancelScheduledDeletionAction(form({ userId: "u-1", reason: REASON }));

    expect(result).toEqual({ ok: true, message: "Deletion cancelled. The account stays and can sign in again." });
    expect(h.state.writes[0]!.args).toEqual({
      where: { id: "u-1", deletedAt: null },
      data: { deletionRequestedAt: null, deletionScheduledFor: null, status: "active" },
    });
  });

  it("keeps an account that was paused before the deletion paused", async () => {
    h.state.user = { status: "suspended", deletedAt: null, deletionScheduledFor: new Date("2027-01-01") };
    h.state.scheduledRow = { metadata: { by: "staff", suspendedByDeletion: false } };

    expect(await cancelScheduledDeletionAction(form({ userId: "u-1", reason: REASON }))).toEqual({ ok: true, message: "Deletion cancelled. The account stays." });
    expect(h.state.writes[0]!.args).toEqual({ where: { id: "u-1", deletedAt: null }, data: { deletionRequestedAt: null, deletionScheduledFor: null } });
  });
});

describe("restoreDeletedTutorAction", () => {
  it("runs the tutor record's own restore and refreshes the page", async () => {
    const result = await restoreDeletedTutorAction(form({ tutorId: "t-1", reason: REASON }));
    expect(result).toMatchObject({ ok: true });
    expect(h.restoreTutorAction).toHaveBeenCalledWith({ tutorId: "t-1", reason: REASON });
    expect(h.revalidatePath).toHaveBeenCalledWith("/admin/system/deletions");
  });

  it("checks the form before asking", async () => {
    expect(await restoreDeletedTutorAction(form({ tutorId: "", reason: REASON }))).toEqual({ ok: false, error: "Pick a tutor." });
    expect(h.restoreTutorAction).not.toHaveBeenCalled();
  });
});
