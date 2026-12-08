// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Item 26: a recoverable tutor delete is erased once its 30-day window has
 * lapsed. One tutor that cannot be erased never stops the rest.
 */

const DAY_MS = 86_400_000;

const h = vi.hoisted(() => {
  const state = {
    due: [] as Array<{ id: string; userId: string | null; deletedAt: Date | null }>,
    claimCount: 1,
    verificationsReady: true,
    writes: [] as Array<{ model: string; args: Record<string, unknown> }>,
    audits: [] as Array<Record<string, unknown>>,
  };
  const write = (model: string, count: () => number = () => 1) =>
    vi.fn(async (args: Record<string, unknown>) => {
      state.writes.push({ model, args });
      return { count: count() };
    });
  const tx = {
    tutor: { updateMany: write("tutor", () => state.claimCount) },
    tutorProfile: { updateMany: write("tutorProfile") },
    tutorLocation: { updateMany: write("tutorLocation") },
    tutorReachPage: { updateMany: write("tutorReachPage") },
    tutorVerification: { updateMany: write("tutorVerification") },
    auditLog: { updateMany: write("auditLog") },
  };
  return {
    state,
    tx,
    findMany: vi.fn(async () => state.due),
    eraseAccountAs: vi.fn(async () => ({ userId: "u", tutorId: "t", redacted: {} })),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ prisma: { tutor: { findMany: h.findMany } } }));
vi.mock("@/lib/admin/schema-ready", () => ({ tableReady: async () => h.state.verificationsReady }));
vi.mock("@/app/admin/_lib/account-control", () => ({
  RECOVERY_WINDOW_DAYS: 30,
  SOFT_DELETE_ACTION: "tutor.soft-delete",
  lapsesAt: (deletedAt: Date) => new Date(deletedAt.getTime() + 30 * 86_400_000),
  eraseAccountAs: h.eraseAccountAs,
}));
vi.mock("@/app/admin/_lib/audit", () => ({
  mutateAs: vi.fn(async (_ctx: unknown, input: Record<string, unknown> & { run: (client: unknown) => Promise<unknown> }) => {
    const result = await input.run(h.tx);
    h.state.audits.push(input);
    return result;
  }),
}));

const { ERASED_NAME, TUTOR_ERASE_BATCH, TUTOR_ERASE_SWEEPER, sweepLapsedTutorDeletions } = await import("../sweep");

const NOW = new Date("2026-12-08T10:00:00.000Z");
const LAPSED = new Date(NOW.getTime() - 31 * DAY_MS);

beforeEach(() => {
  vi.clearAllMocks();
  h.state.due = [];
  h.state.claimCount = 1;
  h.state.verificationsReady = true;
  h.state.writes = [];
  h.state.audits = [];
});

describe("sweepLapsedTutorDeletions", () => {
  it("asks only for recoverable deletes whose window has closed, never an erased one, bounded", async () => {
    await sweepLapsedTutorDeletions(NOW);
    const args = h.findMany.mock.calls[0]![0] as { where: Record<string, unknown>; take: number; orderBy: unknown };

    expect(args.where).toMatchObject({
      deletedAt: { lte: new Date(NOW.getTime() - 30 * DAY_MS) },
      slug: { startsWith: "deleted-" },
      displayName: { not: ERASED_NAME },
    });
    expect(args.take).toBe(TUTOR_ERASE_BATCH);
    expect(args.orderBy).toEqual({ deletedAt: "asc" });
  });

  it("erases a tutor with a login through the standard DPDP erase, under the sweep's own actor", async () => {
    h.state.due = [{ id: "t-1", userId: "u-1", deletedAt: LAPSED }];

    const result = await sweepLapsedTutorDeletions(NOW);

    expect(result).toEqual({ erased: ["t-1"], failed: [] });
    expect(h.eraseAccountAs).toHaveBeenCalledWith(TUTOR_ERASE_SWEEPER, {
      userId: "u-1",
      reason: expect.stringMatching(/30-day recovery window ended/),
      metadata: { source: "tutor-deletion-sweep", tutorId: "t-1" },
    });
    expect(TUTOR_ERASE_SWEEPER.staffId.startsWith("env:")).toBe(true);
  });

  it("redacts a tutor with no login in place, keeping its deletedAt, and clears the recovery snapshot", async () => {
    h.state.due = [{ id: "t-2", userId: null, deletedAt: LAPSED }];

    const result = await sweepLapsedTutorDeletions(NOW);

    expect(result).toEqual({ erased: ["t-2"], failed: [] });
    expect(h.eraseAccountAs).not.toHaveBeenCalled();
    const claim = h.state.writes[0]!;
    expect(claim.model).toBe("tutor");
    expect(claim.args.where).toEqual({ id: "t-2", userId: null, displayName: { not: ERASED_NAME } });
    expect(claim.args.data).toMatchObject({ displayName: ERASED_NAME, email: null, phone: null, bio: null, about: null, avatarUrl: null });
    expect(claim.args.data).not.toHaveProperty("deletedAt");
    expect(h.state.writes.map((entry) => entry.model)).toEqual([
      "tutor",
      "tutorProfile",
      "tutorLocation",
      "tutorReachPage",
      "tutorVerification",
      "auditLog",
    ]);
    expect(h.state.audits[0]).toMatchObject({ action: "account.erase", entityType: "Tutor", entityId: "t-2" });
  });

  it("skips document pointers when the verification table is not migrated", async () => {
    h.state.due = [{ id: "t-2", userId: null, deletedAt: LAPSED }];
    h.state.verificationsReady = false;
    await sweepLapsedTutorDeletions(NOW);
    expect(h.state.writes.map((entry) => entry.model)).not.toContain("tutorVerification");
  });

  it("reports a tutor that cannot be erased and carries on with the rest", async () => {
    h.state.due = [
      { id: "t-1", userId: "u-1", deletedAt: LAPSED },
      { id: "t-3", userId: "u-3", deletedAt: LAPSED },
    ];
    h.eraseAccountAs.mockRejectedValueOnce(new Error("u-1 is a staff account."));

    const result = await sweepLapsedTutorDeletions(NOW);

    expect(result).toEqual({ erased: ["t-3"], failed: [{ tutorId: "t-1", error: "u-1 is a staff account." }] });
  });

  it("rolls back, with no audit row, when another tick erased the tutor first", async () => {
    h.state.due = [{ id: "t-2", userId: null, deletedAt: LAPSED }];
    h.state.claimCount = 0;

    const result = await sweepLapsedTutorDeletions(NOW);

    expect(result.erased).toEqual([]);
    expect(result.failed).toHaveLength(1);
    expect(h.state.writes.map((entry) => entry.model)).toEqual(["tutor"]);
    expect(h.state.audits).toEqual([]);
  });
});
