import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `loadBoardStillAction` is a public POST endpoint that hands out a picture
 * of a child's lesson, so the case worth pinning is the leak: a still id is a
 * cuid that arrives from a page, and a reader that trusted it would hand any
 * board to anyone who could name one.
 *
 * `doubts.ts` is real here, so the second half of the scoping — the still
 * must belong to the class the viewer was found in — is the shipped query,
 * not a stub that agrees with this test.
 */

const db = {
  user: null as { id: string } | null,
  teachingSession: { findFirst: vi.fn() },
  studioEvent: { findFirst: vi.fn() },
};

vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => db.user) }));
vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

const { loadBoardStillAction } = await import("../still-actions");

const STILL = {
  id: "snap_1",
  kind: "board.snapshot",
  payload: { count: 1, elements: [{ id: "el_1", version: 3 }] },
  at: new Date("2026-03-04T11:10:00.000Z"),
};

beforeEach(() => {
  db.user = { id: "stu_1" };
  db.teachingSession.findFirst.mockReset().mockResolvedValue({ id: "ts_1" });
  db.studioEvent.findFirst.mockReset().mockResolvedValue(STILL);
});

describe("loadBoardStillAction", () => {
  it("hands over the board of a class the viewer was in", async () => {
    expect(await loadBoardStillAction({ sessionId: "ts_1", snapshotId: "snap_1" })).toEqual({
      ok: true,
      elements: [{ id: "el_1", version: 3 }],
    });
  });

  it("finds the class only as its student or its tutor", async () => {
    await loadBoardStillAction({ sessionId: "ts_1", snapshotId: "snap_1" });

    expect(db.teachingSession.findFirst.mock.calls[0]?.[0]).toMatchObject({
      where: { id: "ts_1", OR: [{ studentId: "stu_1" }, { tutor: { userId: "stu_1" } }] },
    });
  });

  it("reads no board at all for somebody who was not in the class", async () => {
    db.teachingSession.findFirst.mockResolvedValue(null);

    expect(await loadBoardStillAction({ sessionId: "ts_1", snapshotId: "snap_1" })).toEqual({ ok: false });
    expect(db.studioEvent.findFirst).not.toHaveBeenCalled();
  });

  it("will not lend one class's standing to another class's still", async () => {
    // The viewer IS in ts_1, and names a still from some other lesson. The
    // still is looked up inside ts_1's room, so it is simply not there.
    db.studioEvent.findFirst.mockResolvedValue(null);

    expect(await loadBoardStillAction({ sessionId: "ts_1", snapshotId: "snap_elsewhere" })).toEqual({ ok: false });
    expect(db.studioEvent.findFirst.mock.calls[0]?.[0]).toMatchObject({
      where: { id: "snap_elsewhere", room: { sessionId: "ts_1" } },
    });
  });

  it("refuses a signed-out caller before touching the database", async () => {
    db.user = null;

    expect(await loadBoardStillAction({ sessionId: "ts_1", snapshotId: "snap_1" })).toEqual({ ok: false });
    expect(db.teachingSession.findFirst).not.toHaveBeenCalled();
  });
});
