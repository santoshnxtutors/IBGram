import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Studio wall's three answers an operator acts on: who is in the room,
 * which student never came, and which tutor asked the team for help that
 * nobody has read. In the room is LiveKit's account of it: an open class page
 * stamps the seat and puts nobody in the class. Plus the connected time the
 * webhook measured, which is what lets an attendance suggestion stop saying
 * "not measured".
 */

const NOW = new Date(Date.UTC(2026, 11, 8, 10, 30));
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

type Event = { id: string; roomId: string; actorUserId: string | null; kind: string; at: Date; payload: Record<string, unknown> };
type Seat = { userId: string; role: string; invisible: boolean; joinedAt: Date | null; leftAt: Date | null; rejoinCount: number; connectionGrade: string | null };

const db = vi.hoisted(() => ({
  /** The rooms on the wall. They share one class's times and one list of seats. */
  rooms: ["room-1"],
  seats: [] as Seat[],
  events: [] as Event[],
  reads: [] as Array<{ createdAt: Date; meta: Record<string, unknown> }>,
  scheduledAt: new Date(0),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    studioRoom: {
      findMany: vi.fn(async () =>
        db.rooms.map((id) => ({
          id,
          status: "live",
          openedAt: null,
          startedAt: null,
          endedAt: null,
          sessionId: id.replace("room", "sess"),
          session: {
            subject: "Maths AA HL",
            scheduledAt: db.scheduledAt,
            durationMinutes: 60,
            tutor: { displayName: "Asha" },
            student: { firstName: "Riya", lastName: null, email: "riya@example.com" },
          },
          participants: db.seats,
        })),
      ),
      count: vi.fn(async () => db.rooms.length),
    },
    studioEvent: {
      // The filter, the order and the page size, as Postgres applies them.
      findMany: vi.fn(
        async ({
          where,
          orderBy,
          take,
        }: {
          where: { roomId: { in: string[] }; kind: string | { in: string[] } };
          orderBy: { at: "asc" | "desc" };
          take: number;
        }) =>
          db.events
            .filter(
              (row) =>
                where.roomId.in.includes(row.roomId) &&
                (typeof where.kind === "string" ? row.kind === where.kind : where.kind.in.includes(row.kind)),
            )
            .sort((a, b) => (a.at.getTime() - b.at.getTime()) * (orderBy.at === "asc" ? 1 : -1))
            .slice(0, take),
      ),
      // The newest time anybody was let in, with a connection from that room if LiveKit reported one.
      findFirst: vi.fn(async () => {
        const admitted = db.events
          .filter((row) => row.kind === "lobby.admit")
          .sort((a, b) => b.at.getTime() - a.at.getTime())[0];
        if (!admitted) return null;
        const joined = db.events.filter((row) => row.roomId === admitted.roomId && row.kind === "presence.joined");
        return { room: { events: joined.slice(0, 1) } };
      }),
    },
    /**
     * The unread count, answered as Postgres should answer it: from every row,
     * a room at a time. No database runs here, so these tests prove what the
     * wall does with the answer; what it asks is pinned by its wording.
     */
    $queryRaw: vi.fn(async (_sql: TemplateStringsArray, roomIds: string[]) =>
      roomIds.flatMap((roomId) => {
        const lines = db.events.filter((row) => row.roomId === roomId && row.kind === "whisper");
        const seen = [
          ...lines.filter((row) => row.payload.from === "staff").map((row) => row.at.getTime()),
          ...db.reads
            .filter((read) => read.meta.surface === "studio.whisper" && read.meta.roomId === roomId)
            .map((read) => read.createdAt.getTime()),
        ].reduce((latest, at) => Math.max(latest, at), 0);
        const unread = lines.filter((row) => row.payload.from === "tutor" && row.at.getTime() > seen).length;
        return unread > 0 ? [{ roomId, unread }] : [];
      }),
    ),
  },
}));
vi.mock("@/lib/studio/join", () => ({ endStudio: vi.fn() }));
vi.mock("@/lib/studio/provider", () => ({
  providerStatus: () => ({ configured: true, message: "" }),
}));
vi.mock("../access", () => ({ isMissingTableError: () => false }));
vi.mock("../sessions", () => ({ isMissingColumnError: () => false }));

const { loadStudioWall, studioPresenceForSessions } = await import("../studio");
const { prisma } = await import("@/lib/db");

const seat = (over: Partial<Seat>): Seat => ({
  userId: "tutor-1",
  role: "tutor",
  invisible: false,
  joinedAt: ago(10),
  leftAt: null,
  rejoinCount: 0,
  connectionGrade: null,
  ...over,
});
const whisper = (from: string, minutesAgo: number): Event => ({
  id: `w-${from}-${minutesAgo}`,
  roomId: "room-1",
  actorUserId: null,
  kind: "whisper",
  at: ago(minutesAgo),
  payload: { body: "The student has the wrong paper.", from },
});
const presence = (kind: "joined" | "left", sid: string, minutesAgo: number, userId = "student-1"): Event => ({
  id: `p-${kind}-${sid}`,
  roomId: "room-1",
  actorUserId: userId,
  kind: `presence.${kind}`,
  at: ago(minutesAgo),
  payload: { sid, eventId: `${kind}-${sid}` },
});
/** The tutor letting somebody in. */
const admit = (roomId: string, minutesAgo: number): Event => ({
  id: `admit-${roomId}`,
  roomId,
  actorUserId: "tutor-1",
  kind: "lobby.admit",
  at: ago(minutesAgo),
  payload: { userId: "student-1" },
});
/** LiveKit's webhook is working: the last class anybody was let into, down the corridor, has a connection on record. */
const reporting = (): Event[] => [
  admit("room-0", 1),
  { ...presence("joined", "corridor", 30, "tutor-9"), roomId: "room-0" },
];

beforeEach(() => {
  vi.clearAllMocks();
  db.rooms = ["room-1"];
  db.scheduledAt = ago(12);
  db.seats = [seat({ connectionGrade: "good" })];
  db.events = [];
  db.reads = [];
});

describe("who is in the room, and who is not", () => {
  it("gives each present seat its minutes in the room, and flags the student who never came", async () => {
    const [row] = (await loadStudioWall(NOW)).rows;

    expect(row!.present).toEqual([expect.objectContaining({ role: "tutor", minutesIn: 10, connectionGrade: "good" })]);
    expect(row!.studentMissingMinutes).toBe(12);
    expect(row!.tutorMissingMinutes).toBeNull();
  });

  it("does not put a tutor in the room for having the class page open", async () => {
    // The page was opened twenty minutes ago and "Go in" never pressed; the student is in the class.
    db.seats = [seat({ joinedAt: ago(20) }), seat({ userId: "student-1", role: "student", joinedAt: ago(9) })];
    db.events = [...reporting(), presence("joined", "s", 9)];
    const [row] = (await loadStudioWall(NOW)).rows;

    expect(row!.present.map((person) => person.role)).toEqual(["student"]);
    expect(row!.tutorMissingMinutes).toBe(12);
    expect(row!.attendance.find((proposal) => proposal.role === "tutor")).toMatchObject({
      status: "absent",
      evidence: ["The room never saw this person join."],
    });
  });

  it("says nobody joined when everybody has only opened the page", async () => {
    db.seats = [seat({ joinedAt: ago(20) }), seat({ userId: "student-1", role: "student", joinedAt: ago(14) })];
    db.events = reporting();
    const [row] = (await loadStudioWall(NOW)).rows;

    expect(row!.present).toEqual([]);
    expect(row!.nobodyCame).toBe(true);
    expect(row!.studentMissingMinutes).toBe(12);
  });

  it("takes somebody out when LiveKit saw them go, though they are back on the class page", async () => {
    // Dropped two minutes ago and opened the page again, which clears the seat's `leftAt`.
    db.seats = [seat({ joinedAt: ago(20), rejoinCount: 1 })];
    db.events = [...reporting(), presence("joined", "t", 15, "tutor-1"), presence("left", "t", 2, "tutor-1")];
    const [row] = (await loadStudioWall(NOW)).rows;

    expect(row!.present).toEqual([]);
    expect(row!.tutorMissingMinutes).toBe(12);
    // They did teach for a while, so this is not a class nobody came to.
    expect(row!.nobodyCame).toBe(false);
  });

  it("counts the minutes somebody was connected, not the minutes their page was open", async () => {
    db.seats = [seat({ joinedAt: ago(20) })];
    db.events = [...reporting(), presence("joined", "t", 3, "tutor-1")];
    const [row] = (await loadStudioWall(NOW)).rows;

    expect(row!.present).toEqual([expect.objectContaining({ role: "tutor", minutesIn: 3 })]);
  });

  it("goes by the seat while the webhook is reporting nothing at all", async () => {
    // Somebody was let into this class, and LiveKit has no connection on record for it.
    db.seats = [seat({}), seat({ userId: "student-1", role: "student", joinedAt: ago(9), leftAt: ago(2) })];
    db.events = [admit("room-1", 9)];
    const [row] = (await loadStudioWall(NOW)).rows;

    expect(row!.present).toEqual([expect.objectContaining({ role: "tutor", minutesIn: 10 })]);
    expect(row!.tutorMissingMinutes).toBeNull();
    expect(row!.studentMissingMinutes).toBeNull();
    expect(row!.nobodyCame).toBe(false);
  });

  it("stops flagging the student once they have joined, even if their line has since dropped", async () => {
    db.seats.push(seat({ userId: "student-1", role: "student", joinedAt: ago(9), leftAt: ago(2) }));
    const [row] = (await loadStudioWall(NOW)).rows;

    expect(row!.studentMissingMinutes).toBeNull();
  });

  it("does not flag a student before the class has started", async () => {
    db.scheduledAt = new Date(NOW.getTime() + 15 * 60_000);
    const [row] = (await loadStudioWall(NOW)).rows;

    expect(row!.studentMissingMinutes).toBeNull();
  });

  it("reads LiveKit's rows once, and asks the same few questions however many rooms there are", async () => {
    db.rooms = ["room-1", "room-2", "room-3"];
    db.events = reporting();
    expect((await loadStudioWall(NOW)).rows).toHaveLength(3);

    expect(prisma.studioEvent.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.studioEvent.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });
});

describe("unread whispers", () => {
  it("counts the tutor's lines sent after the team last read the channel", async () => {
    db.events = [whisper("tutor", 8), whisper("tutor", 4)];
    db.reads = [
      { createdAt: ago(6), meta: { surface: "studio.whisper", roomId: "room-1" } },
      // Somebody reading a different class's channel reads nothing here.
      { createdAt: ago(1), meta: { surface: "studio.whisper", roomId: "room-9" } },
    ];
    const [row] = (await loadStudioWall(NOW)).rows;

    expect(row!.unreadWhispers).toBe(1);
  });

  it("treats a reply from the team as having read everything before it", async () => {
    db.events = [whisper("tutor", 8), whisper("staff", 3)];
    const [row] = (await loadStudioWall(NOW)).rows;

    expect(row!.unreadWhispers).toBe(0);
  });

  it("is not hidden by a busier class on the same wall", async () => {
    db.rooms = ["room-1", "room-2"];
    db.events = [
      whisper("tutor", 30),
      // A thousand newer lines from the class next door.
      ...Array.from({ length: 1_000 }, (_, i) => ({ ...whisper("tutor", 20 - i / 100), id: `busy-${i}`, roomId: "room-2" })),
    ];
    const [quiet, busy] = (await loadStudioWall(NOW)).rows;

    expect(quiet!.unreadWhispers).toBe(1);
    expect(busy!.unreadWhispers).toBe(1_000);
  });

  it("asks the database to count them, a room at a time, with no ceiling on the rows", async () => {
    db.rooms = ["room-1", "room-2"];
    await loadStudioWall(NOW);

    const [sql, roomIds] = vi.mocked(prisma.$queryRaw).mock.calls[0]!;
    const text = (sql as TemplateStringsArray).join("?").replace(/\s+/g, " ");
    expect(roomIds).toEqual(["room-1", "room-2"]);
    expect(text).toContain(`COUNT(*)::int AS "unread"`);
    // Unread is a tutor's line later than the team's last reply or read, in that room.
    expect(text).toContain(`WHERE whispers.sender = 'tutor' AND (seen."at" IS NULL OR whispers."at" > seen."at")`);
    expect(text).toContain(`GROUP BY whispers."roomId"`);
    expect(text).not.toMatch(/\bLIMIT\b/i);
  });
});

describe("attendance from the media server's connected time", () => {
  it("suggests from measured minutes once the webhook has reported the seat", async () => {
    db.scheduledAt = ago(60);
    db.seats.push(seat({ userId: "student-1", role: "student", joinedAt: ago(60), rejoinCount: 1 }));
    // Connected 60→40 and 20→now: forty minutes, the twenty-minute dropout left out.
    db.events = [presence("joined", "a", 60), presence("left", "a", 40), presence("joined", "b", 20)];
    const [row] = (await loadStudioWall(NOW)).rows;
    const student = row!.attendance.find((proposal) => proposal.role === "student")!;

    expect(student.coveragePercent).toBe(67);
    expect(student.uncertain).toBe(false);
    expect(student.evidence.join(" ")).toMatch(/Connected for about 40 of 60/);
  });

  it("still says not measured, and asks a human, for a seat the webhook never reported", async () => {
    db.scheduledAt = ago(60);
    db.seats.push(seat({ userId: "student-1", role: "student", joinedAt: ago(60), rejoinCount: 1 }));
    const [row] = (await loadStudioWall(NOW)).rows;
    const student = row!.attendance.find((proposal) => proposal.role === "student")!;

    expect(student.uncertain).toBe(true);
    expect(student.evidence.join(" ")).toMatch(/not measured/);
  });
});

describe("the Sessions page's running-now list", () => {
  it("reads who is in each class's Studio room, from visible seats still in it", async () => {
    const found = await studioPresenceForSessions(["sess-1"]);

    expect(found.get("sess-1")).toEqual({ roomId: "room-1", present: ["tutor"] });
    expect(prisma.studioRoom.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { sessionId: { in: ["sess-1"] } },
        select: expect.objectContaining({
          participants: {
            where: { invisible: false, joinedAt: { not: null }, leftAt: null },
            select: { userId: true, role: true, joinedAt: true, leftAt: true },
          },
        }),
      }),
    );
  });

  it("leaves out somebody who has the class page open and is not in the room", async () => {
    db.seats = [seat({ joinedAt: ago(20) }), seat({ userId: "student-1", role: "student", joinedAt: ago(9) })];
    db.events = [...reporting(), presence("joined", "s", 9)];

    expect((await studioPresenceForSessions(["sess-1"])).get("sess-1")).toEqual({ roomId: "room-1", present: ["student"] });
  });

  it("asks the database nothing for an empty list", async () => {
    expect((await studioPresenceForSessions([])).size).toBe(0);
    expect(prisma.studioRoom.findMany).not.toHaveBeenCalled();
  });
});
