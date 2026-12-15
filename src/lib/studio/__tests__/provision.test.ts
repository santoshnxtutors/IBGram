import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Making a room exist for a class — and, as much, refusing to.
 *
 * `join.test.ts` drives provisioning through a join. These pin the three
 * refusals and the one write a booked demo now relies on, because a demo calls
 * `ensureStudioRoom` the moment it is booked rather than when somebody arrives:
 *
 *   1. **A tutor with no login gets no room.** `StudioParticipant.userId` is a
 *      foreign key to `User`, so the tutor's seat cannot be written. A room made
 *      anyway is a room the student is seated in alone, waiting to be admitted
 *      by somebody who can never arrive.
 *   2. **A called-off class gets no room.** A stale calendar invite must land on
 *      the timetable, not in a working classroom for a lesson that is not on.
 *   3. **Provisioning twice changes nothing.** A demo is provisioned at booking
 *      and again at every join; the second call must not reset `joinedAt`,
 *      which is the attendance record.
 */

const db = {
  teachingSession: { findUnique: vi.fn() },
  studioRoom: { upsert: vi.fn(), findUniqueOrThrow: vi.fn() },
  studioParticipant: { createMany: vi.fn() },
};

vi.mock("@/lib/db", () => ({ prisma: db, default: db }));

const { ensureStudioRoom } = await import("../provision");

const session = (over: Record<string, unknown> = {}) => ({
  id: "s-1",
  status: "scheduled",
  studentId: "u-student",
  tutor: { userId: "u-tutor" },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.studioRoom.upsert.mockResolvedValue({ id: "room-1" });
  db.studioParticipant.createMany.mockResolvedValue({ count: 2 });
});

describe("ensureStudioRoom", () => {
  it("opens no room for a tutor without a login", async () => {
    // Point 1. Refused BEFORE the upsert: a half-built room is worse than
    // none, because the student can enter it and the tutor cannot.
    db.teachingSession.findUnique.mockResolvedValue(session({ tutor: { userId: null } }));

    await expect(ensureStudioRoom("s-1")).resolves.toEqual({ ok: false });
    expect(db.studioRoom.upsert).not.toHaveBeenCalled();
    expect(db.studioParticipant.createMany).not.toHaveBeenCalled();
  });

  it.each(["cancelled", "rescheduled"])("opens no room for a %s class", async (status) => {
    // Point 2.
    db.teachingSession.findUnique.mockResolvedValue(session({ status }));

    await expect(ensureStudioRoom("s-1")).resolves.toEqual({ ok: false });
    expect(db.studioRoom.upsert).not.toHaveBeenCalled();
  });

  it("seats exactly the tutor and the student, without touching existing seats", async () => {
    // Point 3. `update: {}` and `skipDuplicates` are the two halves of "the
    // second call is a no-op" — an update or a plain insert would either reset
    // somebody's arrival or fail on the unique seat.
    db.teachingSession.findUnique.mockResolvedValue(session());

    await expect(ensureStudioRoom("s-1")).resolves.toEqual({ ok: true, roomId: "room-1" });

    expect(db.studioRoom.upsert.mock.calls[0]![0]).toMatchObject({ where: { sessionId: "s-1" }, update: {} });
    expect(db.studioParticipant.createMany.mock.calls[0]![0]).toEqual({
      data: [
        { roomId: "room-1", userId: "u-tutor", role: "tutor" },
        { roomId: "room-1", userId: "u-student", role: "student" },
      ],
      skipDuplicates: true,
    });
  });

  it("uses the winner's room when two people open the class at the same instant", async () => {
    db.teachingSession.findUnique.mockResolvedValue(session());
    db.studioRoom.upsert.mockRejectedValue(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));
    db.studioRoom.findUniqueOrThrow.mockResolvedValue({ id: "room-first" });

    await expect(ensureStudioRoom("s-1")).resolves.toEqual({ ok: true, roomId: "room-first" });
    expect(db.studioParticipant.createMany.mock.calls[0]![0].data[0]).toMatchObject({ roomId: "room-first" });
  });

  it("reports an unmigrated database instead of throwing", async () => {
    // By code: without this branch the first room query 500s the classroom
    // page for a student whose lesson is starting.
    db.teachingSession.findUnique.mockResolvedValue(session());
    db.studioRoom.upsert.mockRejectedValue(Object.assign(new Error("relation missing"), { code: "P2021" }));

    await expect(ensureStudioRoom("s-1")).resolves.toEqual({ ok: false, notMigrated: true });
  });
});
