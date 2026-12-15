import { beforeEach, describe, expect, it, vi } from "vitest";

import { connection, matches, type PresenceRow } from "./sweep-fakes";

/**
 * The student-alone alarm: a tutor who left mid-lesson and has not come back,
 * with the student still waiting in the room. One work item per departure,
 * nothing after the class's scheduled end, and one bad row never stops the
 * next family's alarm.
 */

const T0 = new Date(Date.UTC(2026, 11, 8, 10, 0));
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

type Seat = {
  userId: string;
  role: string;
  invisible: boolean;
  removed: boolean;
  joinedAt: Date | null;
  leftAt: Date | null;
};
type Room = {
  id: string;
  sessionId: string;
  status: string;
  session: { subject: string; status: string; scheduledAt: Date; durationMinutes: number };
  participants: Seat[];
  /** LiveKit's account of who connected, as the webhook keeps it. */
  events: PresenceRow[];
};

const db = vi.hoisted(() => ({
  rooms: [] as Room[],
  /** Whether the last class anybody was let into has a connection on record. */
  webhook: true,
  raised: [] as Array<{ subjectId: string; createdAt: Date }>,
  created: [] as Array<Record<string, unknown>>,
  logged: [] as Array<Record<string, unknown>>,
  failFor: null as string | null,
  notMigrated: false,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    studioRoom: {
      // The filter, the order, the page size and the seats asked for, as Postgres applies them.
      findMany: vi.fn(
        async ({
          where,
          take,
          select,
        }: {
          where: object;
          take: number;
          select: { participants: { where: object } };
        }) => {
          if (db.notMigrated) throw Object.assign(new Error("relation does not exist"), { code: "P2021" });
          return db.rooms
            .filter((row) => matches(row, where))
            .sort((a, b) => (a.id < b.id ? -1 : 1))
            .slice(0, take)
            .map((row) => ({
              ...row,
              participants: row.participants.filter((seat) => matches(seat, select.participants.where)),
            }));
        },
      ),
    },
    studioEvent: {
      findMany: vi.fn(async ({ where }: { where: object }) =>
        db.rooms.flatMap((row) => row.events).filter((event) => matches(event, where)),
      ),
      findFirst: vi.fn(async () => ({ room: { events: db.webhook ? [{ id: "joined" }] : [] } })),
    },
    workItem: {
      findMany: vi.fn(async ({ where }: { where: { subjectId: { in: string[] } } }) =>
        db.raised.filter((row) => where.subjectId.in.includes(row.subjectId)),
      ),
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
vi.mock("../join", () => ({ endStudio: vi.fn() }));

const { ALONE_AFTER_MINUTES, STUDENT_ALONE_TITLE, sweepStudentAlone } = await import("../student-alone");
const { prisma } = await import("@/lib/db");

const seat = (role: "tutor" | "student", leftAt: Date | null = null): Seat => ({
  userId: `${role}-1`,
  role,
  invisible: false,
  removed: false,
  joinedAt: at(0),
  leftAt,
});
/** A class the student is still sitting in, whose tutor was there from the start and left at this minute. */
const room = (sessionId: string, tutorLeftMinute: number, over: Partial<Room["session"]> = {}): Room => ({
  id: `room-${sessionId}`,
  sessionId,
  status: "live",
  session: { subject: "Physics HL", status: "scheduled", scheduledAt: at(0), durationMinutes: 60, ...over },
  participants: [seat("tutor", at(tutorLeftMinute)), seat("student")],
  events: connection(`room-${sessionId}`, at(0), at(tutorLeftMinute)),
});
/** The tutor has opened the class page again, which reopens their seat. "Go in" comes after. */
const pageReopened = (row: Room): Room => ({ ...row, participants: [seat("tutor"), seat("student")] });

beforeEach(() => {
  db.rooms = [];
  db.webhook = true;
  db.raised = [];
  db.created = [];
  db.logged = [];
  db.failFor = null;
  db.notMigrated = false;
  vi.mocked(prisma.studioRoom.findMany).mockClear();
});

describe("sweepStudentAlone", () => {
  it("asks only for rooms where the student sits on and somebody has been gone five minutes", async () => {
    await sweepStudentAlone(at(30));

    const { where } = vi.mocked(prisma.studioRoom.findMany).mock.calls[0]![0] as { where: Record<string, unknown> };
    expect(where).toMatchObject({
      status: { in: ["open", "live"] },
      participants: { some: { role: "student", invisible: false, removed: false, joinedAt: { not: null }, leftAt: null } },
      OR: [
        { participants: { some: { role: "tutor", joinedAt: { not: null }, leftAt: { lte: at(30 - ALONE_AFTER_MINUTES) } } } },
        { events: { some: { kind: "presence.left", at: { lte: at(30 - ALONE_AFTER_MINUTES) } } } },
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

  it("leaves alone a class that was ended, one the student has left too, and a tutor out under five minutes", async () => {
    db.rooms = [
      { ...room("ended", 20), status: "ended" },
      { ...room("both-gone", 20), participants: [seat("tutor", at(20)), seat("student", at(21))] },
      room("just-out", 26),
    ];
    expect(await sweepStudentAlone(at(30))).toBe(0);
  });

  it("still raises it when the tutor has only opened the page again, with when they were last in the room", async () => {
    db.rooms = [pageReopened(room("sess-1", 20))];

    expect(await sweepStudentAlone(at(30))).toBe(1);
    expect(String(db.created[0]!.notes)).toContain(at(20).toISOString());
  });

  it("says nothing once LiveKit has the tutor back in the room", async () => {
    const back = pageReopened(room("sess-1", 20));
    db.rooms = [{ ...back, events: [...back.events, ...connection(back.id, at(22))] }];
    expect(await sweepStudentAlone(at(30))).toBe(0);
  });

  it("goes by the seats alone while LiveKit's webhook is reporting nothing", async () => {
    db.webhook = false;
    db.rooms = [room("pressed-leave", 20), pageReopened(room("seat-open", 20))].map((row) => ({ ...row, events: [] }));

    expect(await sweepStudentAlone(at(30))).toBe(1);
    expect(db.created.map((row) => row.subjectId)).toEqual(["pressed-leave"]);
  });

  it("takes a Leave the tutor pressed when LiveKit's rows for them were lost", async () => {
    db.rooms = [{ ...room("sess-1", 20), events: [] }];

    expect(await sweepStudentAlone(at(30))).toBe(1);
    expect(String(db.created[0]!.notes)).toContain(at(20).toISOString());
  });

  it("leaves a tutor who was never in the room to the absent-tutor alarm", async () => {
    // Let the student in from a page whose own connection never came up. The row is the student's reload.
    const never = pageReopened(room("sess-1", 20));
    db.rooms = [{ ...never, events: connection(never.id, at(1), at(10), "student-1") }];
    expect(await sweepStudentAlone(at(30))).toBe(0);
  });

  it("raises once per departure: not again while they stay gone, again if they leave a second time", async () => {
    db.rooms = [room("sess-1", 20)];
    db.raised = [{ subjectId: "sess-1", createdAt: at(26) }];
    expect(await sweepStudentAlone(at(31))).toBe(0);

    // Back at 35, gone again at 40: the earlier item is about the earlier departure.
    db.rooms = [room("sess-1", 40)];
    expect(await sweepStudentAlone(at(46))).toBe(1);
  });

  it("still reaches a child left alone behind more rooms than one read holds", async () => {
    // Fifty-five the desk already has, and fifty-five more where the class is simply over.
    const ids = Array.from({ length: 55 }, (_, i) => String(i).padStart(2, "0"));
    db.rooms = [
      ...ids.map((id) => room(`a-known-${id}`, 20)),
      ...ids.map((id) => room(`b-over-${id}`, 20, { durationMinutes: 25 })),
      room("z-new", 20),
    ];
    db.raised = ids.map((id) => ({ subjectId: `a-known-${id}`, createdAt: at(26) }));

    expect(await sweepStudentAlone(at(30))).toBe(1);
    expect(db.created.map((row) => row.subjectId)).toEqual(["z-new"]);
  });

  it("stops at a page's worth of alarms, and the next tick carries on from there", async () => {
    db.rooms = Array.from({ length: 70 }, (_, i) => room(`s${String(i).padStart(2, "0")}`, 20));

    expect(await sweepStudentAlone(at(30))).toBe(50);
    db.raised = db.created.map((row) => ({ subjectId: String(row.subjectId), createdAt: at(30) }));
    expect(await sweepStudentAlone(at(35))).toBe(20);
    expect(new Set(db.created.map((row) => row.subjectId)).size).toBe(70);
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
