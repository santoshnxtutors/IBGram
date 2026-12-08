import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The door's server half.
 *
 * The bug these pin: the classroom knocks on every mount, a student reaches the
 * classroom only after being admitted, and `isAdmitted` reads the newest
 * record — so every admitted student knocked themselves back out. The tutor
 * saw them queued again, their own panel polled for the whole lesson, and
 * their next reconnect or breakout recall put them back in the waiting room.
 */

type Event = { roomId: string; kind: string; actorUserId: string | null; at: Date; payload: Record<string, unknown> };
type Seat = { userId: string; role: string; invisible: boolean; removed: boolean };

const db = vi.hoisted(() => ({
  me: "student-1",
  seats: [] as Seat[],
  events: [] as Event[],
  room: null as null | { status: string; session: { scheduledAt: Date; durationMinutes: number } },
}));

vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => ({ id: db.me })) }));

vi.mock("@/lib/db", () => ({
  prisma: {
    studioParticipant: {
      findUnique: vi.fn(
        async ({ where }: { where: { roomId_userId: { userId: string } } }) =>
          db.seats.find((seat) => seat.userId === where.roomId_userId.userId) ?? null,
      ),
      findMany: vi.fn(async () => db.seats.filter((seat) => !seat.removed && !seat.invisible)),
    },
    studioRoom: { findUnique: vi.fn(async () => db.room) },
    studioEvent: {
      findMany: vi.fn(async ({ where }: { where: { kind: { in: string[] } } }) =>
        db.events
          .filter((event) => where.kind.in.includes(event.kind))
          .sort((a, b) => b.at.getTime() - a.at.getTime()),
      ),
      create: vi.fn(async ({ data }: { data: Omit<Event, "at"> }) => {
        const row = { ...data, at: new Date() };
        db.events.push(row);
        return row;
      }),
    },
    user: { findMany: vi.fn(async () => [{ id: "student-1", firstName: "Asha", lastName: "Rao" }]) },
    // Not migrated yet: the queue must still work, just without the check.
    studioPreflight: {
      findFirst: vi.fn(async () => {
        throw Object.assign(new Error("relation missing"), { code: "P2021" });
      }),
    },
  },
}));

const { knockLobbyAction, lobbyStateAction } = await import("../lobby-actions");

const ago = (seconds: number) => new Date(Date.now() - seconds * 1_000);

function admitted(): Event[] {
  return [
    { roomId: "room-1", kind: "lobby.knock", actorUserId: "student-1", at: ago(120), payload: {} },
    { roomId: "room-1", kind: "lobby.admit", actorUserId: "tutor-1", at: ago(60), payload: { userId: "student-1" } },
  ];
}

beforeEach(() => {
  db.me = "student-1";
  db.seats = [
    { userId: "tutor-1", role: "tutor", invisible: false, removed: false },
    { userId: "student-1", role: "student", invisible: false, removed: false },
  ];
  db.events = [];
  db.room = { status: "live", session: { scheduledAt: ago(600), durationMinutes: 60 } };
});

describe("a knock from somebody already let in", () => {
  it("writes nothing, so the classroom mounting does not put them back outside", async () => {
    db.events = admitted();

    expect(await knockLobbyAction({ roomId: "room-1" })).toBe(false);
    expect(db.events).toHaveLength(2);

    const state = await lobbyStateAction({ roomId: "room-1" });
    expect(state.admitted).toBe(true);
  });

  it("leaves the tutor's queue empty and stops them expecting anybody", async () => {
    db.events = admitted();
    await knockLobbyAction({ roomId: "room-1" });

    db.me = "tutor-1";
    const tutor = await lobbyStateAction({ roomId: "room-1" });
    expect(tutor.waiting).toEqual([]);
    // Nobody left to let in, so the tutor's panel has nothing to poll for.
    expect(tutor.expecting).toBe(false);
  });
});

describe("a student at the door", () => {
  it("is recorded, queued for the tutor, and expected until let in", async () => {
    expect(await knockLobbyAction({ roomId: "room-1" })).toBe(true);

    db.me = "tutor-1";
    const tutor = await lobbyStateAction({ roomId: "room-1" });
    expect(tutor.waiting.map((person) => person.userId)).toEqual(["student-1"]);
    expect(tutor.expecting).toBe(true);
  });

  it("is told the class has closed, so the waiting page stops asking", async () => {
    db.room = { status: "ended", session: { scheduledAt: ago(600), durationMinutes: 60 } };
    expect((await lobbyStateAction({ roomId: "room-1" })).closed).toBe(true);

    // Past the window `decideJoin` lets anybody in during, ended or not.
    db.room = { status: "live", session: { scheduledAt: ago(3 * 3_600), durationMinutes: 60 } };
    expect((await lobbyStateAction({ roomId: "room-1" })).closed).toBe(true);
  });
});

describe("a parent sitting in", () => {
  it("knocks like a student, and the tutor's queue says they are the parent", async () => {
    // Seated from the parent portal's "Sit in" (parent-seat.ts).
    db.seats.push({ userId: "parent-1", role: "parent", invisible: false, removed: false });
    db.me = "parent-1";
    expect(await knockLobbyAction({ roomId: "room-1" })).toBe(true);

    db.me = "tutor-1";
    const tutor = await lobbyStateAction({ roomId: "room-1" });
    expect(tutor.waiting).toEqual([
      expect.objectContaining({ userId: "parent-1", name: expect.stringMatching(/\(parent\)$/) }),
    ]);
  });
});
