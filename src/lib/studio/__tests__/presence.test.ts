import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  PRESENCE_JOINED,
  PRESENCE_LEFT,
  foldPresence,
  presenceSignal,
  roomIdFromProviderName,
} from "../presence";

/**
 * Presence by the media server's own account.
 *
 * The seat's `leftAt` was only ever what a browser reported, so a closed tab
 * kept a student "in the room" until the class was ended, and attendance had
 * no connected time at all. These pin the webhook's reading of it: paired by
 * connection, not by arrival order, and never marking gone somebody whose
 * new connection is open.
 */

type Row = { id: string; roomId: string; actorUserId: string | null; kind: string; at: Date; payload: Record<string, unknown> };
type Seat = { roomId: string; userId: string; removed: boolean; joinedAt: Date | null; leftAt: Date | null };

const db = vi.hoisted(() => ({
  events: [] as Row[],
  seats: [] as Seat[],
  room: null as null | { status: string; session: { scheduledAt: Date; durationMinutes: number } },
}));
const endStudio = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("@/lib/db", () => ({
  prisma: {
    studioParticipant: {
      findUnique: vi.fn(async ({ where }: { where: { roomId_userId: { roomId: string; userId: string } } }) => {
        const { roomId, userId } = where.roomId_userId;
        return db.seats.find((seat) => seat.roomId === roomId && seat.userId === userId) ?? null;
      }),
      updateMany: vi.fn(
        async ({ where, data }: { where: Record<string, unknown>; data: Partial<Seat> }) => {
          const matches = db.seats.filter(
            (seat) =>
              seat.roomId === where.roomId &&
              (where.userId === undefined || seat.userId === where.userId) &&
              (where.leftAt === null ? seat.leftAt === null : where.leftAt === undefined || seat.leftAt !== null) &&
              (where.joinedAt === undefined || seat.joinedAt !== null),
          );
          for (const seat of matches) Object.assign(seat, data);
          return { count: matches.length };
        },
      ),
    },
    studioRoom: { findUnique: vi.fn(async () => db.room) },
    studioEvent: {
      findFirst: vi.fn(
        async ({ where }: { where: { roomId: string; kind: string; payload: { path: string[]; equals: string } } }) =>
          db.events.find(
            (row) => row.roomId === where.roomId && row.kind === where.kind && row.payload[where.payload.path[0]!] === where.payload.equals,
          ) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Omit<Row, "id"> }) => {
        const row = { ...data, id: `ev-${db.events.length + 1}` };
        db.events.push(row);
        return row;
      }),
      findMany: vi.fn(
        async ({ where }: { where: { roomId: string | { in: string[] }; actorUserId?: string; kind: { in: string[] } } }) =>
          db.events
            .filter((row) =>
              typeof where.roomId === "string" ? row.roomId === where.roomId : where.roomId.in.includes(row.roomId),
            )
            .filter((row) => where.actorUserId === undefined || row.actorUserId === where.actorUserId)
            .filter((row) => where.kind.in.includes(row.kind))
            .sort((a, b) => a.at.getTime() - b.at.getTime()),
      ),
    },
  },
}));
vi.mock("../join", () => ({ endStudio }));

const { presenceByRoom, recordPresence } = await import("../presence-store");

const T0 = Date.UTC(2026, 11, 8, 10, 0);
const at = (minutes: number) => new Date(T0 + minutes * 60_000);
const seconds = (minutes: number) => minutes * 60;

function webhook(event: string, extra: Record<string, unknown> = {}, room = "ibgram-room-1") {
  return {
    event,
    id: `${event}-${Math.random()}`,
    createdAt: BigInt(Math.floor(at(30).getTime() / 1000)),
    room: { name: room },
    ...extra,
  };
}

const joined = (userId: string, sid: string, minute: number, eventId = `j-${sid}`) =>
  ({ kind: "joined" as const, roomId: "room-1", breakout: false, userId, sid, at: at(minute), eventId });
const left = (userId: string, sid: string, minute: number, eventId = `l-${sid}`) =>
  ({ kind: "left" as const, roomId: "room-1", breakout: false, userId, sid, at: at(minute), eventId });

beforeEach(() => {
  db.events = [];
  db.seats = [
    { roomId: "room-1", userId: "student-1", removed: false, joinedAt: at(0), leftAt: null },
    { roomId: "room-1", userId: "tutor-1", removed: false, joinedAt: at(0), leftAt: null },
  ];
  db.room = { status: "live", session: { scheduledAt: at(0), durationMinutes: 60 } };
  endStudio.mockClear();
});

describe("reading LiveKit's room names", () => {
  it("files a breakout under its class, and refuses a room that is not ours", () => {
    expect(roomIdFromProviderName("ibgram-room-1")).toEqual({ roomId: "room-1", breakout: false });
    expect(roomIdFromProviderName("ibgram-r1-b2")).toEqual({ roomId: "r1", breakout: true });
    expect(roomIdFromProviderName("other-app-room")).toBeNull();
    expect(roomIdFromProviderName(undefined)).toBeNull();
  });
});

describe("a webhook event, as something recorded", () => {
  it("takes the SFU's own join time, and treats an aborted connection as a leave", () => {
    const now = at(99);
    const join = presenceSignal(
      webhook("participant_joined", { participant: { sid: "PA_1", identity: "student-1", joinedAtMs: BigInt(at(2).getTime()) } }),
      now,
    );
    expect(join).toMatchObject({ kind: "joined", roomId: "room-1", userId: "student-1", sid: "PA_1", at: at(2) });

    const aborted = presenceSignal(webhook("participant_connection_aborted", { participant: { sid: "PA_2", identity: "student-1" } }), now);
    expect(aborted).toMatchObject({ kind: "left", sid: "PA_2", at: at(30) });
  });

  it("ignores tracks, strangers' rooms and a participant with no identity", () => {
    const now = at(99);
    expect(presenceSignal(webhook("track_published", { participant: { sid: "PA_1", identity: "x" } }), now)).toBeNull();
    expect(presenceSignal(webhook("participant_left", { participant: { sid: "PA_1", identity: "x" } }, "zoom-1"), now)).toBeNull();
    expect(presenceSignal(webhook("participant_left", { participant: { sid: "PA_1" } }), now)).toBeNull();
    expect(presenceSignal(webhook("room_finished"), now)).toMatchObject({ kind: "finished", roomId: "room-1" });
  });
});

describe("connected time", () => {
  const event = (kind: string, sid: string, minute: number) => ({ kind, sid, at: at(minute) });

  it("pairs each connection with its own leave, whatever order they arrived in", () => {
    const folded = foldPresence(
      [event(PRESENCE_LEFT, "b", 50), event(PRESENCE_JOINED, "a", 0), event(PRESENCE_JOINED, "b", 25), event(PRESENCE_LEFT, "a", 10)],
      at(90),
    );
    // 0–10 and 25–50: thirty-five minutes, with the fifteen-minute dropout left out.
    expect(folded).toEqual({ connectedSeconds: seconds(35), connected: false, measured: true });
  });

  it("counts an open connection up to now, and an overlap once", () => {
    const folded = foldPresence([event(PRESENCE_JOINED, "main", 0), event(PRESENCE_LEFT, "main", 20), event(PRESENCE_JOINED, "breakout", 19)], at(30));
    expect(folded).toEqual({ connectedSeconds: seconds(30), connected: true, measured: true });
  });

  it("says not measured, rather than zero, when the server never reported the seat", () => {
    expect(foldPresence([], at(30))).toEqual({ connectedSeconds: 0, connected: false, measured: false });
  });
});

describe("recordPresence", () => {
  it("settles a closed tab's leave at the server's time", async () => {
    await recordPresence(joined("student-1", "PA_1", 1), at(31));
    expect(await recordPresence(left("student-1", "PA_1", 30), at(31))).toBe("recorded");

    expect(db.seats.find((seat) => seat.userId === "student-1")?.leftAt).toEqual(at(30));
  });

  it("does not mark gone somebody whose reload's new connection is already open", async () => {
    await recordPresence(joined("student-1", "PA_old", 1), at(31));
    await recordPresence(joined("student-1", "PA_new", 29), at(31));
    await recordPresence(left("student-1", "PA_old", 30), at(31));

    expect(db.seats.find((seat) => seat.userId === "student-1")?.leftAt).toBeNull();
  });

  it("clears an earlier leave when the server sees them connect again", async () => {
    db.seats[0]!.leftAt = at(10);
    await recordPresence(joined("student-1", "PA_2", 12), at(13));
    expect(db.seats[0]!.leftAt).toBeNull();
  });

  it("records a redelivered webhook once, and nothing for somebody with no seat", async () => {
    await recordPresence(joined("student-1", "PA_1", 1, "same-id"), at(2));
    expect(await recordPresence(joined("student-1", "PA_1", 1, "same-id"), at(2))).toBe("duplicate");
    expect(await recordPresence(joined("stranger", "PA_9", 1), at(2))).toBe("ignored");
    expect(db.events).toHaveLength(1);
  });

  it("settles every seat when the room closes, and ends the class only once its time is over", async () => {
    const finished = { kind: "finished" as const, roomId: "room-1", breakout: false, at: at(40), eventId: "rf-1" };
    expect(await recordPresence(finished, at(40))).toBe("recorded");
    expect(db.seats.every((seat) => seat.leftAt?.getTime() === at(40).getTime())).toBe(true);
    // Forty minutes into an hour: a dropped tutor must still be able to come back.
    expect(endStudio).not.toHaveBeenCalled();

    await recordPresence({ ...finished, at: at(61), eventId: "rf-2" }, at(61));
    expect(endStudio).toHaveBeenCalledWith("room-1", null, at(61));
  });

  it("feeds connected time per seat to the readers, and leaves an unreported seat out", async () => {
    await recordPresence(joined("student-1", "PA_1", 0), at(1));
    await recordPresence(left("student-1", "PA_1", 45), at(46));

    const presence = await presenceByRoom([{ id: "room-1", until: at(60) }]);
    expect(presence.get("room-1")?.get("student-1")).toEqual({ connectedSeconds: seconds(45), connected: false, measured: true });
    expect(presence.get("room-1")?.has("tutor-1")).toBe(false);
  });
});
