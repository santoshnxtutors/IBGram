/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `/tutor`'s work supply and needs-you list, read through the loaders of the
 * pages they link to, so the home page cannot disagree with them.
 */

const h = vi.hoisted(() => ({
  tutorContext: vi.fn(),
  tutorScope: vi.fn(),
  requestFeed: vi.fn(),
  demoQueue: vi.fn(),
  loadAttendanceQueue: vi.fn(),
  loadNoteDesk: vi.fn(),
  loadVerification: vi.fn(),
  count: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: { homeworkSubmission: { count: h.count } } }));
vi.mock("../t1-actions", () => ({ loadVerification: h.loadVerification }));
vi.mock("../t2-data", () => ({ tutorContext: h.tutorContext, requestFeed: h.requestFeed, demoQueue: h.demoQueue }));
vi.mock("../t3-data", () => ({
  MIGRATION_PENDING: "migration-pending",
  isNotMigrated: (error: unknown) => (error as { code?: string })?.code === "P2021",
  tutorScope: h.tutorScope,
  loadAttendanceQueue: h.loadAttendanceQueue,
  loadNoteDesk: h.loadNoteDesk,
}));

const { loadTodayWork } = await import("../t3-today");

const NOW = new Date("2026-12-08T10:00:00Z");

const request = (id: string, over: Record<string, unknown> = {}) => ({
  request: {
    id,
    subjectName: "Physics",
    curriculum: "IB",
    grade: "DP1",
    mode: "online",
    areaName: "DLF Phase 2",
    createdAt: new Date(NOW.getTime() - 2 * 3_600_000),
    ...over,
  },
  blockedReason: null as string | null,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.tutorContext.mockResolvedValue({ tutorId: "tut-1", userId: "u-1" });
  h.tutorScope.mockResolvedValue({ tutorId: "tut-1", userId: "u-1", timezone: "Asia/Kolkata" });
  h.requestFeed.mockResolvedValue({
    state: "ready",
    verdict: { blockedBy: null },
    entries: [request("r1"), { ...request("r2"), blockedReason: "Already pitched." }, request("r3"), request("r4"), request("r5")],
  });
  h.demoQueue.mockResolvedValue({ waiting: [{}], upcoming: [{}, {}], unbooked: [{}] });
  h.loadAttendanceQueue.mockResolvedValue({ due: [{ classes: [{}, {}] }, { classes: [{}] }], recent: [] });
  h.loadNoteDesk.mockResolvedValue({ awaiting: [{}], written: [] });
  h.count.mockResolvedValue(0);
  h.loadVerification.mockResolvedValue({ verdict: { requirements: [{ state: "needs-attention" }, { state: "verified" }] } });
});

describe("loadTodayWork", () => {
  it("offers the first three requests the tutor may pitch for, masked and worded", async () => {
    const { supply } = await loadTodayWork(NOW);
    expect(supply.map((item) => item.id)).toEqual(["r1", "r3", "r4"]);
    expect(supply[0]).toEqual({ id: "r1", title: "Physics · IB · DP1", detail: "Online · DLF Phase 2", askedAgo: "2h ago" });
  });

  it("offers nothing while the feed is blocked, so the column explains the block instead", async () => {
    h.requestFeed.mockResolvedValue({
      state: "ready",
      verdict: { blockedBy: "paused", emptyReason: "Your profile is paused." },
      entries: [request("r1")],
    });
    const work = await loadTodayWork(NOW);
    expect(work.supply).toEqual([]);
    expect(work.blocked).toBe("Your profile is paused.");
  });

  it("counts what is waiting the way each page counts it", async () => {
    const { needsYou } = await loadTodayWork(NOW);
    expect(needsYou.map((item) => [item.key, item.count])).toEqual([
      ["demos", 2],
      ["registers", 3],
      ["notes", 1],
      ["verification", 1],
    ]);
    expect(h.count).toHaveBeenCalledWith({ where: { reviewedAt: null, homework: { tutorId: "tut-1" } } });
    expect(h.loadAttendanceQueue).toHaveBeenCalledWith(expect.objectContaining({ tutorId: "tut-1" }), NOW);
  });

  it("leaves out a count whose tables are not migrated rather than claiming zero", async () => {
    h.loadNoteDesk.mockResolvedValue("migration-pending");
    h.count.mockRejectedValue(Object.assign(new Error("no table"), { code: "P2021" }));
    const keys = (await loadTodayWork(NOW)).needsYou.map((item) => item.key);
    expect(keys).not.toContain("notes");
    expect(keys).not.toContain("homework");
  });

  it("reads nothing for somebody with no tutor profile", async () => {
    h.tutorScope.mockResolvedValue(null);
    expect(await loadTodayWork(NOW)).toEqual({ supply: [], blocked: null, needsYou: [] });
    expect(h.requestFeed).not.toHaveBeenCalled();
  });
});
