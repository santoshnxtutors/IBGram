import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Studio wall's three answers an operator acts on: how long each person
 * has been in the room, which student never came, and which tutor asked the
 * team for help that nobody has read. Plus the connected time the LiveKit
 * webhook measured, which is what lets an attendance suggestion stop saying
 * "not measured".
 */

const NOW = new Date(Date.UTC(2026, 11, 8, 10, 30));
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

type Event = { id: string; roomId: string; actorUserId: string | null; kind: string; at: Date; payload: Record<string, unknown> };
type Seat = { userId: string; role: string; invisible: boolean; joinedAt: Date | null; leftAt: Date | null; rejoinCount: number; connectionGrade: string | null };

const db = vi.hoisted(() => ({
  seats: [] as Seat[],
  events: [] as Event[],
  reads: [] as Array<{ createdAt: Date; meta: Record<string, unknown> }>,
  scheduledAt: new Date(0),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    studioRoom: {
      findMany: vi.fn(async () => [
        {
          id: "room-1",
          status: "live",
          openedAt: null,
          startedAt: null,
          endedAt: null,
          sessionId: "sess-1",
          session: {
            subject: "Maths AA HL",
            scheduledAt: db.scheduledAt,
            durationMinutes: 60,
            tutor: { displayName: "Asha" },
            student: { firstName: "Riya", lastName: null, email: "riya@example.com" },
          },
          participants: db.seats,
        },
      ]),
      count: vi.fn(async () => 1),
    },
    studioEvent: {
      findMany: vi.fn(async ({ where }: { where: { roomId: { in: string[] }; kind: string | { in: string[] } } }) =>
        db.events.filter(
          (row) =>
            where.roomId.in.includes(row.roomId) &&
            (typeof where.kind === "string" ? row.kind === where.kind : where.kind.in.includes(row.kind)),
        ),
      ),
    },
    accessLog: {
      findMany: vi.fn(async ({ where }: { where: { createdAt: { gte: Date } } }) =>
        db.reads.filter((read) => read.createdAt >= where.createdAt.gte),
      ),
    },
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
const presence = (kind: "joined" | "left", sid: string, minutesAgo: number): Event => ({
  id: `p-${kind}-${sid}`,
  roomId: "room-1",
  actorUserId: "student-1",
  kind: `presence.${kind}`,
  at: ago(minutesAgo),
  payload: { sid, eventId: `${kind}-${sid}` },
});

beforeEach(() => {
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
          participants: { where: { invisible: false, joinedAt: { not: null }, leftAt: null }, select: { role: true } },
        }),
      }),
    );
  });

  it("asks the database nothing for an empty list", async () => {
    vi.mocked(prisma.studioRoom.findMany).mockClear();
    expect((await studioPresenceForSessions([])).size).toBe(0);
    expect(prisma.studioRoom.findMany).not.toHaveBeenCalled();
  });
});
