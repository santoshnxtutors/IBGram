import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A seat is not a way in. A student or parent the tutor has not admitted has a
 * `StudioParticipant` row from the moment they open the link, and every in-room
 * server action used to accept that row: class chat, polls, doubts, the IA/EE
 * document and breakouts all worked from the waiting room.
 */

type Seat = { userId: string; role: string; invisible: boolean; removed: boolean };
type Row = { kind: string; actorUserId: string; at: Date; payload: { userId?: string } };

const db = vi.hoisted(() => ({
  seat: null as Seat | null,
  events: [] as Row[],
  /** Whether a parent is still linked to the child; the rule itself is `parent-seat.test.ts`'s. */
  parentLinked: true,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  prisma: {
    studioParticipant: { findUnique: vi.fn(async () => db.seat) },
    studioEvent: {
      // This person's newest row: their own knock, or an admit that names them.
      findFirst: vi.fn(
        async ({ where }: { where: { OR: [{ actorUserId: string }, { payload: { equals: string } }] } }) =>
          db.events
            .filter((row) =>
              row.kind === "lobby.knock"
                ? row.actorUserId === where.OR[0].actorUserId
                : row.payload.userId === where.OR[1].payload.equals,
            )
            .sort((a, b) => b.at.getTime() - a.at.getTime())[0] ?? null,
      ),
    },
  },
}));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => (db.seat ? { id: db.seat.userId } : null)) }));
vi.mock("../parent-seat", () => ({ parentMayStay: vi.fn(async () => db.parentLinked) }));

const { participantOf } = await import("../seat");
const { prisma } = await import("@/lib/db");
const reads = {
  seat: vi.mocked(prisma.studioParticipant.findUnique),
  door: vi.mocked(prisma.studioEvent.findFirst),
};

const at = (minute: number) => new Date(Date.UTC(2026, 11, 9, 10, minute));
const knock = (userId: string, minute: number): Row => ({ kind: "lobby.knock", actorUserId: userId, at: at(minute), payload: {} });
const admit = (userId: string, minute: number): Row => ({
  kind: "lobby.admit",
  actorUserId: "tutor-1",
  at: at(minute),
  payload: { userId },
});
const seat = (role: string, extra: Partial<Seat> = {}): Seat => ({ userId: `${role}-1`, role, invisible: false, removed: false, ...extra });

/** A room of its own per test: a yes is remembered for as long as the process runs. */
let rooms = 0;
let room = "";

beforeEach(() => {
  rooms += 1;
  room = `room-${rooms}`;
  db.seat = null;
  db.events = [];
  db.parentLinked = true;
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("participantOf", () => {
  it("gives a student still knocking no seat in the class", async () => {
    db.seat = seat("student");
    db.events = [knock("student-1", 1)];
    expect(await participantOf(room)).toBeNull();
  });

  it("gives a parent who pressed Sit in, and was never let in, no seat either", async () => {
    db.seat = seat("parent");
    expect(await participantOf(room)).toBeNull();
  });

  it("seats a student once the tutor has admitted them", async () => {
    db.seat = seat("student");
    db.events = [knock("student-1", 1), admit("student-1", 2)];
    expect(await participantOf(room)).toMatchObject({ userId: "student-1", role: "student" });
  });

  it("does not let another student's admission count for this one", async () => {
    db.seat = seat("student");
    db.events = [knock("student-1", 1), admit("student-2", 2)];
    expect(await participantOf(room)).toBeNull();
  });

  it("lets the doorway itself (knock, lobby status, pre-flight) run while waiting", async () => {
    db.seat = seat("student");
    expect(await participantOf(room, { waiting: true })).toMatchObject({ userId: "student-1" });
  });

  it("never gates the tutor, or an invisible observer", async () => {
    db.seat = seat("tutor");
    expect(await participantOf(room)).toMatchObject({ role: "tutor" });
    db.seat = seat("staff", { invisible: true });
    expect(await participantOf(room)).toMatchObject({ role: "staff" });
  });

  it("still refuses a removed seat, even an admitted one, even at the door", async () => {
    db.seat = seat("student", { removed: true });
    db.events = [knock("student-1", 1), admit("student-1", 2)];
    expect(await participantOf(room)).toBeNull();
    expect(await participantOf(room, { waiting: true })).toBeNull();
  });

  it("keeps an admitted student in however often somebody else knocks", async () => {
    // Read off the room's newest rows, this student's admission would be pushed
    // out of sight by one waiting seat knocking in a loop.
    db.seat = seat("student");
    db.events = [admit("student-1", 1), ...Array.from({ length: 500 }, () => knock("parent-9", 2))];
    expect(await participantOf(room)).toMatchObject({ userId: "student-1" });
  });

  it("answers null, not an error, for a room id that is not one", async () => {
    db.seat = seat("tutor");
    for (const bad of [undefined, null, "", 7, { not: "room-1" }, ["room-1"], "r".repeat(65)]) {
      expect(await participantOf(bad as string)).toBeNull();
    }
    expect(reads.seat).not.toHaveBeenCalled();
  });
});

describe("what is remembered about an admission", () => {
  it("asks the database once for a student who is in, and again after ten minutes", async () => {
    db.seat = seat("student");
    db.events = [admit("student-1", 1)];
    const start = Date.now();

    await participantOf(room);
    vi.setSystemTime(start + 10 * 60_000 - 1);
    expect(await participantOf(room)).not.toBeNull();
    expect(reads.door).toHaveBeenCalledTimes(1);

    vi.setSystemTime(start + 10 * 60_000);
    expect(await participantOf(room)).not.toBeNull();
    expect(reads.door).toHaveBeenCalledTimes(2);
  });

  it("never remembers a no, so being let in works at once", async () => {
    db.seat = seat("student");
    db.events = [knock("student-1", 1)];
    expect(await participantOf(room)).toBeNull();

    db.events.push(admit("student-1", 2));
    expect(await participantOf(room)).not.toBeNull();
  });

  it("is for one room, and is no use to somebody since removed", async () => {
    db.seat = seat("student");
    db.events = [admit("student-1", 1)];
    expect(await participantOf(room)).not.toBeNull();

    db.events = [];
    expect(await participantOf(`${room}-another`)).toBeNull();

    db.seat = seat("student", { removed: true });
    expect(await participantOf(room)).toBeNull();
  });
});

describe("a parent whose access to the child has ended", () => {
  it("loses the seat, in the room and at the door, though the tutor had let them in", async () => {
    db.seat = seat("parent");
    db.events = [knock("parent-1", 1), admit("parent-1", 2)];
    expect(await participantOf(room)).toMatchObject({ role: "parent" });

    db.parentLinked = false;
    expect(await participantOf(room)).toBeNull();
    expect(await participantOf(room, { waiting: true })).toBeNull();

    db.parentLinked = true;
    expect(await participantOf(room)).toMatchObject({ role: "parent" });
  });

  it("is never asked about anybody else", async () => {
    db.parentLinked = false;
    db.seat = seat("student");
    db.events = [admit("student-1", 1)];
    expect(await participantOf(room)).not.toBeNull();
    expect(await participantOf(room, { waiting: true })).not.toBeNull();
  });
});

describe("how much one person may send into one room", () => {
  it("answers null past five hundred calls in a minute, until the next minute", async () => {
    db.seat = seat("tutor");
    for (let i = 0; i < 499; i += 1) await participantOf(room);
    expect(await participantOf(room)).not.toBeNull();
    expect(await participantOf(room)).toBeNull();
    // Refused before the seat is read, so a flood does not cost a query each.
    expect(reads.seat).toHaveBeenCalledTimes(500);

    // Their other class, and the other people in this one, are not affected.
    expect(await participantOf(`${room}-another`)).not.toBeNull();
    db.seat = seat("staff", { invisible: true });
    expect(await participantOf(room)).not.toBeNull();

    db.seat = seat("tutor");
    vi.setSystemTime(Date.now() + 60_001);
    expect(await participantOf(room)).not.toBeNull();
  });

  it("counts the doorway apart, so nobody ringing the lobby in a loop can take the tutor's controls away", async () => {
    // Every ring has the tutor's browser read the lobby again, so this is the
    // one count somebody else can use up. It still has an end.
    db.seat = seat("tutor");
    for (let i = 0; i < 500; i += 1) await participantOf(room, { waiting: true });
    expect(await participantOf(room, { waiting: true })).toBeNull();

    // Letting in, muting, saving the board and ending the class all ask this.
    expect(await participantOf(room)).toMatchObject({ role: "tutor" });
  });
});
