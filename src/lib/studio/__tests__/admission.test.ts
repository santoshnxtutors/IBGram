import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A seat is not a way in. A student or parent the tutor has not admitted has a
 * `StudioParticipant` row from the moment they open the link, and every in-room
 * server action used to accept that row: class chat, polls, doubts, the IA/EE
 * document and breakouts all worked from the waiting room.
 */

type Seat = { userId: string; role: string; invisible: boolean; removed: boolean };
type Row = { kind: string; actorUserId: string | null; at: Date; payload: unknown };

const db = vi.hoisted(() => ({
  seat: null as Seat | null,
  events: [] as Row[],
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  prisma: {
    studioParticipant: { findUnique: vi.fn(async () => db.seat) },
    studioEvent: { findMany: vi.fn(async () => db.events) },
  },
}));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => (db.seat ? { id: db.seat.userId } : null)) }));

const { participantOf } = await import("../seat");

const at = (minute: number) => new Date(Date.UTC(2026, 11, 9, 10, minute));
const knock = (userId: string, minute: number): Row => ({ kind: "lobby.knock", actorUserId: userId, at: at(minute), payload: {} });
const admit = (userId: string, minute: number): Row => ({
  kind: "lobby.admit",
  actorUserId: "tutor-1",
  at: at(minute),
  payload: { userId },
});
const seat = (role: string, extra: Partial<Seat> = {}): Seat => ({ userId: `${role}-1`, role, invisible: false, removed: false, ...extra });

beforeEach(() => {
  db.seat = null;
  db.events = [];
});

describe("participantOf", () => {
  it("gives a student still knocking no seat in the class", async () => {
    db.seat = seat("student");
    db.events = [knock("student-1", 1)];
    expect(await participantOf("room-1")).toBeNull();
  });

  it("gives a parent who pressed Sit in, and was never let in, no seat either", async () => {
    db.seat = seat("parent");
    expect(await participantOf("room-1")).toBeNull();
  });

  it("seats a student once the tutor has admitted them", async () => {
    db.seat = seat("student");
    db.events = [knock("student-1", 1), admit("student-1", 2)];
    expect(await participantOf("room-1")).toMatchObject({ userId: "student-1", role: "student" });
  });

  it("does not let another student's admission count for this one", async () => {
    db.seat = seat("student");
    db.events = [knock("student-1", 1), admit("student-2", 2)];
    expect(await participantOf("room-1")).toBeNull();
  });

  it("lets the doorway itself (knock, lobby status, pre-flight) run while waiting", async () => {
    db.seat = seat("student");
    expect(await participantOf("room-1", { waiting: true })).toMatchObject({ userId: "student-1" });
  });

  it("never gates the tutor, or an invisible observer", async () => {
    db.seat = seat("tutor");
    expect(await participantOf("room-1")).toMatchObject({ role: "tutor" });
    db.seat = seat("staff", { invisible: true });
    expect(await participantOf("room-1")).toMatchObject({ role: "staff" });
  });

  it("still refuses a removed seat, even an admitted one, even at the door", async () => {
    db.seat = seat("student", { removed: true });
    db.events = [knock("student-1", 1), admit("student-1", 2)];
    expect(await participantOf("room-1")).toBeNull();
    expect(await participantOf("room-1", { waiting: true })).toBeNull();
  });
});
