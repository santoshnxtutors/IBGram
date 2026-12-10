import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The board snapshot is a public POST that writes up to ~1 MB of JSONB into
 * the live database. A seat used to be all it took, on every call, for ever.
 * These pin the three limits: the board's own pace, the class's window, and a
 * seat ops removed (whose snapshot would otherwise undo an erase).
 */

type Row = { id: string; roomId: string; actorUserId: string; kind: string; at: Date; payload?: unknown };

const db = vi.hoisted(() => ({
  seat: { userId: "student-1", role: "student", invisible: false, removed: false },
  room: { status: "live", session: { scheduledAt: new Date(), durationMinutes: 60 } },
  events: [] as Row[],
}));

// Admission is its own gate with its own tests (admission.test.ts); every seat here is in.
vi.mock("@/lib/studio/admission", () => ({ admittedTo: vi.fn(async () => true) }));
vi.mock("@/lib/db", () => ({
  prisma: {
    studioParticipant: { findUnique: vi.fn(async () => db.seat) },
    studioRoom: { findUnique: vi.fn(async () => db.room) },
    studioEvent: {
      // Newest first, of one kind or several, at or after `at.gte` when given.
      findFirst: vi.fn(
        async ({ where }: { where: { roomId: string; kind: string | { in: string[] }; at?: { gte: Date } } }) => {
          const kinds = typeof where.kind === "string" ? [where.kind] : where.kind.in;
          const rows = db.events
            .filter((row) => row.roomId === where.roomId && kinds.includes(row.kind))
            .filter((row) => !where.at || row.at >= where.at.gte)
            .sort((a, b) => b.at.getTime() - a.at.getTime());
          return rows[0] ?? null;
        },
      ),
      create: vi.fn(async ({ data }: { data: Omit<Row, "id" | "at"> }) => {
        const row = { ...data, id: `ev-${db.events.length + 1}`, at: new Date() };
        db.events.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
        const row = db.events.find((event) => event.id === where.id)!;
        Object.assign(row, data);
        return row;
      }),
    },
  },
}));
vi.mock("@/lib/auth/server", () => ({ getServerUser: vi.fn(async () => ({ id: "student-1" })) }));
vi.mock("@/lib/studio/join", () => ({ endStudio: vi.fn(), leaveStudio: vi.fn() }));

const { latestBoardAction, snapshotBoardAction } = await import("../actions");

const drawing = [{ id: "el-1", version: 1, versionNonce: 1 }];

beforeEach(() => {
  db.events = [];
  // Only the tutor draws, so only the tutor's seat writes stills.
  db.seat = { userId: "tutor-1", role: "tutor", invisible: false, removed: false };
  db.room = { status: "live", session: { scheduledAt: new Date(), durationMinutes: 60 } };
});

describe("snapshotBoardAction", () => {
  it("writes one still, and nothing more until half the snapshot interval has passed", async () => {
    await snapshotBoardAction({ roomId: "room-1", elements: drawing });
    await snapshotBoardAction({ roomId: "room-1", elements: drawing });

    expect(db.events).toHaveLength(1);
  });

  it("writes nothing once the class's window has closed", async () => {
    // A 60-minute class that started three hours ago.
    db.room.session.scheduledAt = new Date(Date.now() - 3 * 3_600_000);
    await snapshotBoardAction({ roomId: "room-1", elements: drawing });

    expect(db.events).toEqual([]);
  });

  it("writes nothing for a seat ops removed, so an erased board stays erased", async () => {
    db.seat.removed = true;
    await snapshotBoardAction({ roomId: "room-1", elements: drawing });

    expect(db.events).toEqual([]);
  });
});

describe("a lesson's worth of stills", () => {
  /** Ages every row past the throttle, as half a minute of teaching would. */
  const later = () => {
    for (const row of db.events) row.at = new Date(row.at.getTime() - 20_000);
  };
  const stills = () => db.events.filter((row) => row.kind === "board.snapshot");

  it("overwrites the newest still while nothing could have picked it, instead of adding a copy", async () => {
    /**
     * Every still is the whole board, so a row per save made an hour of
     * drawing store the board a hundred and twenty times over.
     */
    await snapshotBoardAction({ roomId: "room-1", elements: drawing });
    later();
    const more = [...drawing, { id: "el-2", version: 1, versionNonce: 2 }];
    await snapshotBoardAction({ roomId: "room-1", elements: more });

    expect(stills()).toHaveLength(1);
    expect(stills()[0]!.payload).toEqual({ count: 2, elements: more });
  });

  it("keeps the still a pinned doubt points at, and starts the next one beside it", async () => {
    // `doubts.ts` attaches a doubt to the newest still at or before it.
    await snapshotBoardAction({ roomId: "room-1", elements: drawing });
    later();
    db.events.push({ id: "pin-1", roomId: "room-1", actorUserId: "student-1", kind: "doubt.pin", at: new Date() });
    await snapshotBoardAction({ roomId: "room-1", elements: [...drawing, { id: "el-2", version: 1, versionNonce: 2 }] });

    expect(stills()).toHaveLength(2);
    expect(stills()[0]!.payload).toEqual({ count: 1, elements: drawing });
  });

  it("refuses a student's still outright, so crafted elements never become the class record", async () => {
    db.events.push({
      id: "tutor-still",
      roomId: "room-1",
      actorUserId: "tutor-1",
      kind: "board.snapshot",
      at: new Date(Date.now() - 20_000),
      payload: { count: 1, elements: drawing },
    });
    db.seat = { userId: "student-1", role: "student", invisible: false, removed: false };
    await snapshotBoardAction({ roomId: "room-1", elements: [{ id: "forged", version: 1, versionNonce: 9 }] });
    db.seat = { userId: "parent-1", role: "parent", invisible: false, removed: false };
    await snapshotBoardAction({ roomId: "room-1", elements: [{ id: "forged", version: 1, versionNonce: 9 }] });

    expect(stills()).toHaveLength(1);
    expect(db.events.find((row) => row.id === "tutor-still")).toMatchObject({
      actorUserId: "tutor-1",
      payload: { count: 1, elements: drawing },
    });
  });
});

describe("latestBoardAction", () => {
  it("hands the saved board to the tutor's seat, and to nobody else's", async () => {
    await snapshotBoardAction({ roomId: "room-1", elements: drawing });
    expect(await latestBoardAction({ roomId: "room-1" })).toEqual(drawing);

    db.seat = { userId: "student-1", role: "student", invisible: false, removed: false };
    expect(await latestBoardAction({ roomId: "room-1" })).toEqual([]);
  });
});
