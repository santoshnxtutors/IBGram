// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The nightly thread verifier: once a night, on the server, recorded where
 * staff can see it.
 *
 * The migration's seven-clean-days gate had nothing running it: CI has no
 * database. These pin the bookkeeping that makes the gate countable — one audit
 * row per IST night, a streak that a missed night breaks, and a notice for
 * drift, for a night that could not run, and for the seventh clean night. The
 * database and the verifier's SQL are fakes: .env points at production.
 */

const h = vi.hoisted(() => ({
  history: [] as Array<{ action: string; entityId: string | null }>,
  created: [] as Array<Record<string, unknown>>,
  notices: [] as Array<{ draft: Record<string, unknown>; to: readonly string[] }>,
  tableReady: true,
  flag: false,
  report: null as Record<string, unknown> | null,
  verifyError: null as Error | null,
  historyError: null as Error | null,
  verifyCalls: 0,
}));

vi.mock("@/lib/db", () => {
  const prisma = {
    auditLog: {
      findMany: vi.fn(async () => {
        if (h.historyError) throw h.historyError;
        return h.history;
      }),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        h.created.push(args.data);
        return { id: "a-1" };
      }),
    },
  };
  return { prisma, default: prisma };
});
vi.mock("@/lib/notify", () => ({
  escalationRecipients: vi.fn(async () => ["s-owner", "s-lead"]),
  raiseNotification: vi.fn(async (draft: Record<string, unknown>, to: readonly string[]) => {
    h.notices.push({ draft, to });
    return { created: to.length, duplicates: 0, error: null };
  }),
}));
vi.mock("../dual-write", () => ({
  threadsTableReady: async () => h.tableReady,
  threadsReadFlagSet: () => h.flag,
}));
vi.mock("../verify", () => ({
  runThreadVerify: async () => {
    h.verifyCalls += 1;
    if (h.verifyError) throw h.verifyError;
    return h.report;
  },
}));

const { cleanNightStreak, sweepThreadVerify, verifyNight } = await import("../verify-sweep");

/** 02:30 IST on 9 December. */
const AFTER_TWO_IST = new Date("2026-12-08T21:00:00.000Z");
/** 01:30 IST on 9 December. */
const BEFORE_TWO_IST = new Date("2026-12-08T20:00:00.000Z");

const CLEAN = {
  ok: true,
  verdict: "No drift. Thread holds exactly what Conversation holds.",
  counts: { conversations: 4, threads: 6, tutoringThreads: 4, tutoringParticipants: 8, messages: 9, linkedMessages: 9 },
  problems: [],
  elapsedSeconds: 0.4,
};

const DRIFT = {
  ...CLEAN,
  ok: false,
  verdict: "1 problem(s) found. Thread and Conversation disagree — do NOT advance the migration.",
  problems: ["thread t-1 holds 2 messages, its conversation holds 3"],
};

/** Clean rows for the `count` nights before 9 December, newest first. */
function cleanNightsBefore(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    action: "threads.verify.clean",
    entityId: `2026-12-0${8 - index}`,
  }));
}

beforeEach(() => {
  h.history = [];
  h.created = [];
  h.notices = [];
  h.tableReady = true;
  h.flag = false;
  h.report = structuredClone(CLEAN);
  h.verifyError = null;
  h.historyError = null;
  h.verifyCalls = 0;
});

describe("verifyNight", () => {
  it("buckets by IST date and opens at 02:00 IST", () => {
    expect(verifyNight(BEFORE_TWO_IST)).toEqual({ night: "2026-12-09", due: false });
    expect(verifyNight(AFTER_TWO_IST)).toEqual({ night: "2026-12-09", due: true });
    // 23:00 IST is still the same night's date, and due.
    expect(verifyNight(new Date("2026-12-09T17:30:00.000Z"))).toEqual({ night: "2026-12-09", due: true });
  });
});

describe("cleanNightStreak", () => {
  it("counts clean nights in a row ending tonight", () => {
    const rows = [{ night: "2026-12-09", clean: true }, ...cleanNightsBefore(3).map((row) => ({ night: row.entityId, clean: true }))];
    expect(cleanNightStreak(rows, "2026-12-09")).toBe(4);
  });

  it("is broken by a night nobody verified", () => {
    const rows = [
      { night: "2026-12-09", clean: true },
      { night: "2026-12-08", clean: true },
      { night: "2026-12-06", clean: true },
    ];
    expect(cleanNightStreak(rows, "2026-12-09")).toBe(2);
  });

  it("does not count a night with any red row", () => {
    const rows = [
      { night: "2026-12-09", clean: true },
      { night: "2026-12-08", clean: true },
      { night: "2026-12-08", clean: false },
    ];
    expect(cleanNightStreak(rows, "2026-12-09")).toBe(1);
    expect(cleanNightStreak([{ night: "2026-12-09", clean: false }], "2026-12-09")).toBe(0);
  });
});

describe("sweepThreadVerify", () => {
  it("does nothing at all before 02:00 IST", async () => {
    const result = await sweepThreadVerify(BEFORE_TWO_IST);

    expect(result.skipped).toBeTruthy();
    expect(h.verifyCalls).toBe(0);
    expect(h.created).toEqual([]);
  });

  it("verifies once after 02:00 IST and records the night in the audit log", async () => {
    h.history = cleanNightsBefore(5);

    const result = await sweepThreadVerify(AFTER_TWO_IST);

    expect(result).toEqual({ night: "2026-12-09", outcome: "clean", problems: 0, cleanStreak: 6 });
    expect(h.created).toEqual([
      expect.objectContaining({
        actorId: null,
        action: "threads.verify.clean",
        entityType: "ThreadMigration",
        entityId: "2026-12-09",
        metadata: expect.objectContaining({ cleanStreak: 6, problemCount: 0, readsFrom: "conversation" }),
      }),
    ]);
    // A sixth clean night is a row, not a notice.
    expect(h.notices).toEqual([]);
  });

  it("does not run twice in one night", async () => {
    h.history = [{ action: "threads.verify.clean", entityId: "2026-12-09" }];

    const result = await sweepThreadVerify(AFTER_TWO_IST);

    expect(result.skipped).toBe("Already verified tonight.");
    expect(h.verifyCalls).toBe(0);
    expect(h.created).toEqual([]);
  });

  it("records drift, resets the streak and tells the leads urgently", async () => {
    h.history = cleanNightsBefore(6);
    h.report = structuredClone(DRIFT);

    const result = await sweepThreadVerify(AFTER_TWO_IST);

    expect(result).toMatchObject({ outcome: "drift", problems: 1, cleanStreak: 0 });
    expect(h.created[0]).toMatchObject({
      action: "threads.verify.drift",
      metadata: { problems: DRIFT.problems, cleanStreak: 0 },
    });
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]!.to).toEqual(["s-owner", "s-lead"]);
    expect(h.notices[0]!.draft).toMatchObject({
      kind: "threads.verify.drift",
      priority: "urgent",
      subjectType: "ThreadMigration",
      subjectId: "2026-12-09",
      href: "/admin/logs/audit/?q=threads.verify",
    });
    expect(String(h.notices[0]!.draft.body)).toContain("thread t-1 holds 2 messages");
  });

  it("says reads can move on the seventh clean night, and only while they have not", async () => {
    h.history = cleanNightsBefore(6);

    const result = await sweepThreadVerify(AFTER_TWO_IST);

    expect(result.cleanStreak).toBe(7);
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]!.draft).toMatchObject({ kind: "threads.verify.clean", priority: "normal" });
    expect(String(h.notices[0]!.draft.body)).toContain("THREADS_READ_SOURCE");

    h.notices = [];
    h.created = [];
    h.flag = true;
    await sweepThreadVerify(AFTER_TWO_IST);
    expect(h.created[0]).toMatchObject({ metadata: { readsFrom: "thread" } });
    expect(h.notices).toEqual([]);
  });

  it("records a verifier that throws as a failed night, and never throws itself", async () => {
    h.history = cleanNightsBefore(3);
    h.verifyError = new Error("canceling statement due to statement timeout");

    const result = await sweepThreadVerify(AFTER_TWO_IST);

    expect(result).toMatchObject({ outcome: "failed", cleanStreak: 0 });
    expect(h.created[0]).toMatchObject({
      action: "threads.verify.failed",
      metadata: { error: "canceling statement due to statement timeout" },
    });
    expect(h.notices[0]!.draft).toMatchObject({ kind: "threads.verify.failed", priority: "normal" });
  });

  it("verifies nothing where the Thread table does not exist", async () => {
    h.tableReady = false;

    const result = await sweepThreadVerify(AFTER_TWO_IST);

    expect(result.skipped).toMatch(/Thread table/);
    expect(h.verifyCalls).toBe(0);
    expect(h.created).toEqual([]);
  });

  it("returns a database failure instead of throwing it", async () => {
    h.historyError = new Error("Connection terminated unexpectedly");

    const result = await sweepThreadVerify(AFTER_TWO_IST);

    expect(result.error).toBe("Connection terminated unexpectedly");
    expect(h.created).toEqual([]);
  });
});
