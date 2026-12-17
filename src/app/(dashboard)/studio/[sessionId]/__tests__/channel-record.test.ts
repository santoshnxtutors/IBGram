import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The hands and doubts the room keeps, and who may read them back.
 *
 * `recordChannelAction` is a public POST: these pin who may write which kind
 * (the tutor may now pin a doubt for the student, tagged as theirs, and take a
 * hand down) and `classroomSignalsAction` is the read a reload rebuilds the
 * panel from — a seat in the room, or nothing.
 */

type Seat = { userId: string; role: string; invisible: boolean; removed: boolean };
type Row = { id: string; kind: string; actorUserId: string | null; at: Date; payload: unknown };

const db = vi.hoisted(() => ({
  seat: null as Seat | null,
  room: { status: "live", session: { scheduledAt: new Date(), durationMinutes: 60 } } as { status: string } | null,
  created: [] as Array<{ roomId: string; actorUserId: string; kind: string; payload: unknown }>,
  rows: [] as Row[],
  findMany: vi.fn(),
}));

// Admission is its own gate with its own tests (admission.test.ts); every seat here is in.
vi.mock("@/lib/studio/admission", () => ({ admittedTo: vi.fn(async () => true) }));
vi.mock("@/lib/db", () => ({
  prisma: {
    studioParticipant: { findUnique: vi.fn(async () => db.seat) },
    studioRoom: { findUnique: vi.fn(async () => db.room) },
    studioEvent: {
      create: vi.fn(async ({ data }: { data: (typeof db.created)[number] }) => {
        db.created.push(data);
        return data;
      }),
      // The one lookup: has this person's doubt been kept under this wire id?
      findFirst: vi.fn(
        async ({ where }: { where: { roomId: string; kind: string; actorUserId: string; payload: { path: string[]; equals: string } } }) =>
          db.created.find(
            (row) =>
              row.roomId === where.roomId &&
              row.kind === where.kind &&
              row.actorUserId === where.actorUserId &&
              (row.payload as Record<string, unknown>)[where.payload.path[0]!] === where.payload.equals,
          ) ?? null,
      ),
      findMany: db.findMany,
    },
  },
}));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => (db.seat ? { id: db.seat.userId } : null)) }));
vi.mock("@/lib/studio/join", () => ({ endStudio: vi.fn(), leaveStudio: vi.fn() }));

const { classroomSignalsAction, recordChannelAction } = await import("../actions");

const seat = (role: string, extra: Partial<Seat> = {}): Seat => ({
  userId: `${role}-1`,
  role,
  invisible: false,
  removed: false,
  ...extra,
});

beforeEach(() => {
  db.seat = null;
  db.room = { status: "live", session: { scheduledAt: new Date(), durationMinutes: 60 } } as never;
  db.created = [];
  db.rows = [];
  db.findMany.mockReset();
  db.findMany.mockImplementation(async () => db.rows);
});

describe("recordChannelAction", () => {
  it("keeps a tutor's doubt pinned for the student, tagged with the tutor's role and the wire id", async () => {
    db.seat = seat("tutor");
    await recordChannelAction({ roomId: "room-1", kind: "doubt.pin", text: " the limits ", id: "wire-7" });

    expect(db.created).toEqual([
      {
        roomId: "room-1",
        actorUserId: "tutor-1",
        kind: "doubt.pin",
        payload: { role: "tutor", text: "the limits", clientId: "wire-7" },
      },
    ]);
  });

  it("keeps one doubt when the browser sends it again, and another person's under the same id as theirs", async () => {
    // The answer was lost on its way back, so the pin was tried again: one doubt is one piece of homework.
    db.seat = seat("student");
    await recordChannelAction({ roomId: "room-1", kind: "doubt.pin", text: "why dx?", id: "wire-7" });
    await recordChannelAction({ roomId: "room-1", kind: "doubt.pin", text: "why dx?", id: "wire-7" });
    expect(db.created).toHaveLength(1);

    db.seat = seat("tutor");
    await recordChannelAction({ roomId: "room-1", kind: "doubt.pin", text: "the limits", id: "wire-7" });
    expect(db.created.map((row) => row.actorUserId)).toEqual(["student-1", "tutor-1"]);
  });

  it("pins nothing for a parent or an invisible observer", async () => {
    db.seat = seat("parent");
    await recordChannelAction({ roomId: "room-1", kind: "doubt.pin", text: "why?" });
    db.seat = seat("staff", { invisible: true });
    await recordChannelAction({ roomId: "room-1", kind: "doubt.pin", text: "why?" });

    expect(db.created).toEqual([]);
  });

  it("keeps the tutor taking a hand down, and refuses it from anybody else", async () => {
    db.seat = seat("student");
    await recordChannelAction({ roomId: "room-1", kind: "hand.clear", target: "student-2" });
    expect(db.created).toEqual([]);

    db.seat = seat("tutor");
    await recordChannelAction({ roomId: "room-1", kind: "hand.clear", target: "student-1" });
    await recordChannelAction({ roomId: "room-1", kind: "hand.clear" });
    expect(db.created).toEqual([
      { roomId: "room-1", actorUserId: "tutor-1", kind: "hand.clear", payload: { role: "tutor", target: "student-1" } },
    ]);
  });

  it("refuses a kind that is not on the list", async () => {
    db.seat = seat("tutor");
    await recordChannelAction({ roomId: "room-1", kind: "moderation.end" });
    expect(db.created).toEqual([]);
  });
});

describe("classroomSignalsAction", () => {
  it("reads nothing for somebody with no seat in the room", async () => {
    expect(await classroomSignalsAction({ roomId: "room-1" })).toEqual([]);
    expect(db.findMany).not.toHaveBeenCalled();
  });

  it("reads only the signal kinds, newest first and bounded, flattened for the panel", async () => {
    db.seat = seat("student");
    db.rows = [
      { id: "ev-1", kind: "doubt.pin", actorUserId: "student-1", at: new Date(1_000), payload: { text: "dx?", clientId: "w-1", role: "student" } },
    ];

    expect(await classroomSignalsAction({ roomId: "room-1" })).toEqual([
      { id: "ev-1", kind: "doubt.pin", actorUserId: "student-1", at: 1_000, text: "dx?", target: undefined, clientId: "w-1", role: "student" },
    ]);
    const [query] = db.findMany.mock.calls[0] as [{ where: { kind: { in: string[] } }; take: number; orderBy: unknown }];
    // Never a whisper or a board: those have readers of their own.
    expect(query.where.kind.in.sort()).toEqual(["doubt.pin", "hand.clear", "hand.lower", "hand.raise"]);
    expect(query.take).toBe(500);
    expect(query.orderBy).toEqual({ at: "desc" });
  });

  it("sends who is lost to the tutor and to the student who said it, never to a classmate or a parent", async () => {
    const lost = (id: string, actorUserId: string) => ({
      id,
      kind: "doubt.pin",
      actorUserId,
      at: new Date(1_000),
      payload: { text: "I'm lost here", clientId: id, role: "student" },
    });
    const asked = { id: "ev-3", kind: "doubt.pin", actorUserId: "student-2", at: new Date(1_000), payload: { text: "dx?", role: "student" } };
    db.rows = [lost("ev-1", "student-1"), lost("ev-2", "student-2"), asked];
    const ids = async () => (await classroomSignalsAction({ roomId: "room-1" })).map(({ id }) => id);

    db.seat = seat("student");
    expect(await ids()).toEqual(["ev-1", "ev-3"]);
    db.seat = seat("parent");
    expect(await ids()).toEqual(["ev-3"]);
    db.seat = seat("tutor");
    expect(await ids()).toEqual(["ev-1", "ev-2", "ev-3"]);
  });

  it("reads as empty, not as a crash, before the Studio tables exist", async () => {
    db.seat = seat("student");
    db.findMany.mockRejectedValue(Object.assign(new Error("relation does not exist"), { code: "P2021" }));

    expect(await classroomSignalsAction({ roomId: "room-1" })).toEqual([]);
  });
});
