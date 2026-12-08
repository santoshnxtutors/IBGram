import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The student-alone alarm: a tutor who left mid-lesson and has not come back,
 * with the student still waiting in the room. One work item per departure,
 * nothing after the class's scheduled end, and one bad row never stops the
 * next family's alarm.
 */

const T0 = new Date(Date.UTC(2026, 11, 8, 10, 0));
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

type Room = {
  sessionId: string;
  session: { subject: string; scheduledAt: Date; durationMinutes: number };
  participants: { leftAt: Date | null }[];
};

const db = vi.hoisted(() => ({
  rooms: [] as Room[],
  raised: [] as Array<{ subjectId: string; createdAt: Date }>,
  created: [] as Array<Record<string, unknown>>,
  logged: [] as Array<Record<string, unknown>>,
  failFor: null as string | null,
  notMigrated: false,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    studioRoom: {
      findMany: vi.fn(async () => {
        if (db.notMigrated) throw Object.assign(new Error("relation does not exist"), { code: "P2021" });
        return db.rooms;
      }),
    },
    workItem: {
      findMany: vi.fn(async () => db.raised),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (data.subjectId === db.failFor) throw new Error("connection reset");
        db.created.push(data);
        return data;
      }),
    },
    eventLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        db.logged.push(data);
        return data;
      }),
    },
  },
}));
vi.mock("../provision", () => ({
  isStudioNotMigrated: (error: unknown) => (error as { code?: string }).code === "P2021",
}));

const { ALONE_AFTER_MINUTES, STUDENT_ALONE_TITLE, sweepStudentAlone } = await import("../student-alone");
const { prisma } = await import("@/lib/db");

const room = (sessionId: string, tutorLeftMinute: number, over: Partial<Room["session"]> = {}): Room => ({
  sessionId,
  session: { subject: "Physics HL", scheduledAt: at(0), durationMinutes: 60, ...over },
  participants: [{ leftAt: at(tutorLeftMinute) }],
});

beforeEach(() => {
  db.rooms = [];
  db.raised = [];
  db.created = [];
  db.logged = [];
  db.failFor = null;
  db.notMigrated = false;
  vi.mocked(prisma.studioRoom.findMany).mockClear();
});

describe("sweepStudentAlone", () => {
  it("asks only for rooms where the student sits on while the tutor has been gone five minutes", async () => {
    await sweepStudentAlone(at(30));

    const { where } = vi.mocked(prisma.studioRoom.findMany).mock.calls[0]![0] as { where: Record<string, unknown> };
    expect(where).toMatchObject({
      status: { in: ["open", "live"] },
      AND: [
        { participants: { some: { role: "student", invisible: false, removed: false, joinedAt: { not: null }, leftAt: null } } },
        { participants: { some: { role: "tutor", joinedAt: { not: null }, leftAt: { lte: at(30 - ALONE_AFTER_MINUTES) } } } },
        { participants: { none: { role: "tutor", joinedAt: { not: null }, leftAt: null } } },
      ],
    });
  });

  it("raises one problem for the class, with when the tutor left", async () => {
    db.rooms = [room("sess-1", 20)];

    expect(await sweepStudentAlone(at(30))).toBe(1);
    expect(db.created).toEqual([
      expect.objectContaining({
        type: "problem",
        title: `${STUDENT_ALONE_TITLE} — Physics HL`,
        subjectType: "TeachingSession",
        subjectId: "sess-1",
        priority: 1,
        status: "open",
      }),
    ]);
    expect(String(db.created[0]!.notes)).toContain(at(20).toISOString());
    expect(db.logged).toEqual([expect.objectContaining({ type: "session.student_alone_auto", subjectId: "sess-1" })]);
  });

  it("raises once per departure: not again while they stay gone, again if they leave a second time", async () => {
    db.rooms = [room("sess-1", 20)];
    db.raised = [{ subjectId: "sess-1", createdAt: at(26) }];
    expect(await sweepStudentAlone(at(31))).toBe(0);

    // Back at 35, gone again at 40: the earlier item is about the earlier departure.
    db.rooms = [room("sess-1", 40)];
    expect(await sweepStudentAlone(at(46))).toBe(1);
  });

  it("says nothing once the class's scheduled time is over", async () => {
    db.rooms = [room("sess-1", 50)];
    expect(await sweepStudentAlone(at(61))).toBe(0);
  });

  it("keeps going past a row it cannot write", async () => {
    db.rooms = [room("bad", 20), room("good", 20)];
    db.failFor = "bad";
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await sweepStudentAlone(at(30))).toBe(1);
    expect(db.created.map((row) => row.subjectId)).toEqual(["good"]);
    errors.mockRestore();
  });

  it("does nothing on a database without the Studio tables", async () => {
    db.notMigrated = true;
    expect(await sweepStudentAlone(at(30))).toBe(0);
  });
});
