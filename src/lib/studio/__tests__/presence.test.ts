import { beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIT_KIND } from "../lobby";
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
      // A row whose primary key is taken is skipped, as Postgres does it.
      createMany: vi.fn(async ({ data }: { data: Row[]; skipDuplicates: true }) => {
        const fresh = data.filter((row) => !db.events.some((kept) => kept.id === row.id));
        db.events.push(...fresh);
        return { count: fresh.length };
      }),
      // The order and the page size too, so a read that is cut short is cut where it would be.
      findMany: vi.fn(
        async ({
          where,
          orderBy,
          take,
        }: {
          where: { roomId: string | { in: string[] }; actorUserId?: string; kind: { in: string[] } };
          orderBy: { at: "asc" | "desc" };
          take: number;
        }) =>
          db.events
            .filter((row) =>
              typeof where.roomId === "string" ? row.roomId === where.roomId : where.roomId.in.includes(row.roomId),
            )
            .filter((row) => where.actorUserId === undefined || row.actorUserId === where.actorUserId)
            .filter((row) => where.kind.in.includes(row.kind))
            .sort((a, b) => (a.at.getTime() - b.at.getTime()) * (orderBy.at === "asc" ? 1 : -1))
            .slice(0, take),
      ),
      // The newest row of a kind, with the rows of another kind from the same room.
      findFirst: vi.fn(
        async ({
          where,
          select,
        }: {
          where: { kind: string };
          orderBy: { at: "desc" };
          select: { room: { select: { events: { where: { kind: string }; take: number } } } };
        }) => {
          const { events } = select.room.select;
          const newest = db.events.filter((row) => row.kind === where.kind).sort((a, b) => b.at.getTime() - a.at.getTime())[0];
          if (!newest) return null;
          const inRoom = db.events.filter((row) => row.roomId === newest.roomId && row.kind === events.where.kind);
          return { room: { events: inRoom.slice(0, events.take) } };
        },
      ),
    },
  },
}));
vi.mock("../join", () => ({ endStudio }));

const { lastSeenByRoom, lastSeenBySeat, presenceByRoom, recordPresence } = await import("../presence-store");
const { prisma } = await import("@/lib/db");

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

/** A presence row already in the record. */
const stored = (roomId: string, userId: string, kind: string, sid: string, minute: number): Row => {
  const id = `${roomId}-${sid}-${kind}`;
  return { id, roomId, actorUserId: userId, kind, at: at(minute), payload: { sid, eventId: id } };
};
/** A line that dropped and came back `count` times from the start of the class, every one of them closed. */
const drops = (roomId: string, userId: string, count: number): Row[] =>
  Array.from({ length: count }, (_, i) => [
    stored(roomId, userId, PRESENCE_JOINED, `drop-${i}`, i * 0.02),
    stored(roomId, userId, PRESENCE_LEFT, `drop-${i}`, i * 0.02 + 0.01),
  ]).flat();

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
    expect(folded).toEqual({ connectedSeconds: seconds(35), connected: false, lastSeenAt: at(50), measured: true });
  });

  it("counts an open connection up to now, and an overlap once", () => {
    const folded = foldPresence([event(PRESENCE_JOINED, "main", 0), event(PRESENCE_LEFT, "main", 20), event(PRESENCE_JOINED, "breakout", 19)], at(30));
    expect(folded).toEqual({ connectedSeconds: seconds(30), connected: true, lastSeenAt: at(30), measured: true });
  });

  it("says not measured, rather than zero, when the server never reported the seat", () => {
    const nothing = { connectedSeconds: 0, connected: false, lastSeenAt: null, measured: false };
    expect(foldPresence([], at(30))).toEqual(nothing);
    // A connection that was aborted is a leave with no join: nobody was ever in.
    expect(foldPresence([event(PRESENCE_LEFT, "aborted", 2)], at(30))).toEqual(nothing);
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

  it("records two copies of one webhook once when they arrive together", async () => {
    const copy = joined("student-1", "PA_1", 1, "same-id");
    const results = await Promise.all([recordPresence(copy, at(2)), recordPresence(copy, at(2))]);
    expect(results.sort()).toEqual(["duplicate", "recorded"]);
    expect(db.events).toHaveLength(1);

    // And the room closing, whose second copy would settle the seats and end the class again.
    const finished = { kind: "finished" as const, roomId: "room-1", breakout: false, at: at(61), eventId: "rf-1" };
    const closings = await Promise.all([recordPresence(finished, at(61)), recordPresence(finished, at(61))]);
    expect(closings.sort()).toEqual(["duplicate", "recorded"]);
    expect(db.events).toHaveLength(2);
    expect(endStudio).toHaveBeenCalledTimes(1);
  });

  it("settles the seat on the second copy when the first failed after keeping the row", async () => {
    await recordPresence(joined("student-1", "PA_1", 1), at(1));
    vi.mocked(prisma.studioParticipant.updateMany).mockRejectedValueOnce(new Error("connection reset"));
    await expect(recordPresence(left("student-1", "PA_1", 30), at(30))).rejects.toThrow("connection reset");
    expect(db.seats[0]!.leftAt).toBeNull();

    expect(await recordPresence(left("student-1", "PA_1", 30), at(31))).toBe("duplicate");
    expect(db.seats[0]!.leftAt).toEqual(at(30));
    expect(db.events).toHaveLength(2);
  });

  it("does not empty the room again for a second copy of it closing", async () => {
    const finished = { kind: "finished" as const, roomId: "room-1", breakout: false, at: at(20), eventId: "rf-1" };
    await recordPresence(finished, at(20));
    await recordPresence(joined("tutor-1", "PA_back", 21), at(21));

    expect(await recordPresence(finished, at(22))).toBe("duplicate");
    expect(db.seats.find((seat) => seat.userId === "tutor-1")?.leftAt).toBeNull();
  });

  it("goes by a seat's newest connections, however often the line has dropped", async () => {
    // Six hundred rows, more than one read of a seat holds, and settled as gone.
    db.events = drops("room-1", "student-1", 300);
    db.seats[0]!.leftAt = at(20);
    await recordPresence(joined("student-1", "PA_back", 25), at(26));
    expect(db.seats[0]!.leftAt).toBeNull();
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
    expect(presence.get("room-1")?.get("student-1")).toEqual({
      connectedSeconds: seconds(45),
      connected: false,
      lastSeenAt: at(45),
      measured: true,
    });
    expect(presence.get("room-1")?.has("tutor-1")).toBe(false);
  });
});

describe("presenceByRoom", () => {
  it("never cuts a room's newest events to fit in a noisier room's", async () => {
    db.events = [
      // Over two thousand rows from one bad line, which is back on at the end.
      ...drops("noisy", "student-1", 1_100),
      stored("noisy", "student-1", PRESENCE_JOINED, "back", 40),
      stored("quiet", "student-2", PRESENCE_JOINED, "only", 0),
      stored("quiet", "student-2", PRESENCE_LEFT, "only", 45),
      stored("later", "student-3", PRESENCE_JOINED, "only", 50),
    ];

    const presence = await presenceByRoom(["noisy", "quiet", "later"].map((id) => ({ id, until: at(60) })));
    expect(presence.get("quiet")?.get("student-2")).toEqual({
      connectedSeconds: seconds(45),
      connected: false,
      lastSeenAt: at(45),
      measured: true,
    });
    expect(presence.get("later")?.get("student-3")).toEqual({
      connectedSeconds: seconds(10),
      connected: true,
      lastSeenAt: at(60),
      measured: true,
    });
    expect(presence.get("noisy")?.get("student-1")?.connected).toBe(true);
  });
});

describe("lastSeenByRoom", () => {
  /** A room with one tutor's seat in it, the class page opened eight minutes before the start. */
  const room = (id: string, leftAt: Date | null = null, joinedAt: Date | null = at(-8)) => ({
    id,
    participants: [{ userId: "tutor-1", joinedAt, leftAt }],
  });
  /** The tutor letting somebody in. */
  const admit = (roomId: string, minute: number): Row => ({
    id: `${roomId}-admit`,
    roomId,
    actorUserId: "tutor-1",
    kind: ADMIT_KIND,
    at: at(minute),
    payload: { userId: "student-1" },
  });

  it("is who LiveKit had in the room, not who had the page open", async () => {
    db.events = [
      stored("in", "tutor-1", PRESENCE_JOINED, "still-open", 1),
      admit("in", 2),
      stored("dropped", "tutor-1", PRESENCE_JOINED, "first", 1),
      stored("dropped", "tutor-1", PRESENCE_LEFT, "first", 5),
      stored("dropped", "tutor-1", PRESENCE_JOINED, "second", 6),
      stored("dropped", "tutor-1", PRESENCE_LEFT, "second", 20),
    ];

    const seen = await lastSeenByRoom([room("in"), room("dropped"), room("only-the-page")], at(30));
    expect(Object.fromEntries(seen)).toEqual({ in: at(30), dropped: at(20) });
  });

  it("keeps a Leave the tutor pressed when LiveKit's word of it was lost", async () => {
    db.events = [stored("left", "tutor-1", PRESENCE_JOINED, "still-open", 1), admit("left", 2)];
    expect((await lastSeenByRoom([room("left", at(12))], at(30))).get("left")).toEqual(at(12));
  });

  it("goes by the seat alone while the last class anybody was let into has no connection on record", async () => {
    // The webhook worked yesterday, and has reported nothing today.
    db.events = [
      stored("yesterday", "tutor-1", PRESENCE_JOINED, "then", -1_440),
      admit("yesterday", -1_439),
      admit("today", 2),
    ];

    const seen = await lastSeenByRoom([room("open"), room("left", at(12)), room("never-opened", null, null)], at(30));
    expect(Object.fromEntries(seen)).toEqual({ open: at(30), left: at(12) });
  });

  it("says it seat by seat too, from rows the caller has already read", async () => {
    db.events = [
      stored("class", "tutor-1", PRESENCE_JOINED, "still-open", 1),
      admit("class", 2),
      stored("class", "student-1", PRESENCE_JOINED, "dropped", 3),
      stored("class", "student-1", PRESENCE_LEFT, "dropped", 20),
    ];
    const seats = ["tutor-1", "student-1", "only-the-page"].map((userId) => ({ userId, joinedAt: at(-8), leftAt: null }));
    const read = await presenceByRoom([{ id: "class", until: at(30) }]);
    vi.mocked(prisma.studioEvent.findMany).mockClear();

    const seen = await lastSeenBySeat([{ id: "class", participants: seats }], at(30), read);
    expect(Object.fromEntries(seen.get("class") ?? [])).toEqual({ "tutor-1": at(30), "student-1": at(20) });
    expect(prisma.studioEvent.findMany).not.toHaveBeenCalled();
  });
});
