import "server-only";

import { prisma } from "@/lib/db";

import { endStudio } from "./join";
import { ADMIT_KIND } from "./lobby";
import {
  PRESENCE_FINISHED,
  PRESENCE_JOINED,
  PRESENCE_KINDS,
  PRESENCE_LEFT,
  type PresenceEvent,
  type PresenceSignal,
  type SeatPresence,
  foldPresence,
  presenceEventFrom,
} from "./presence";

/**
 * The webhook's writes, and the reads that turn them into connected time.
 *
 * Every write is idempotent on LiveKit's own event id, because LiveKit
 * redelivers a webhook that did not get a 2xx, and the second copy can land
 * while the first is still being written. A seat's `leftAt` is settled only
 * when the fold says no connection of theirs is still open, so the late leave
 * of the connection a reload replaced cannot mark somebody gone who is sitting
 * in the class.
 */

/**
 * A seat's presence rows is a handful a lesson; these are ceilings, not pages.
 * Both are read newest first, so what falls off past one is the oldest.
 */
const SEAT_EVENT_LIMIT = 500;
const ROOM_EVENT_LIMIT = 2_000;

export type PresenceResult = "recorded" | "duplicate" | "ignored";

/**
 * Keep one event, and say whether this copy of the webhook was the one kept.
 *
 * The row's primary key is made from LiveKit's event id, so two copies arriving
 * together are settled by the database: one is written and the other is skipped.
 * Looking for the event first and then writing it let both through.
 */
async function recordOnce(row: {
  roomId: string;
  actorUserId: string | null;
  kind: string;
  at: Date;
  payload: { eventId: string; sid?: string; breakout?: boolean };
}): Promise<boolean> {
  const { count } = await prisma.studioEvent.createMany({
    data: [{ ...row, id: `${row.roomId}:${row.kind}:${row.payload.eventId}` }],
    skipDuplicates: true,
  });
  return count > 0;
}

export async function recordPresence(signal: PresenceSignal, now = new Date()): Promise<PresenceResult> {
  if (signal.kind === "finished") return roomFinished(signal, now);

  const seat = await prisma.studioParticipant.findUnique({
    where: { roomId_userId: { roomId: signal.roomId, userId: signal.userId } },
    select: { removed: true },
  });
  // Somebody with no seat in the class: not ours to record.
  if (!seat) return "ignored";

  const kept = await recordOnce({
    roomId: signal.roomId,
    actorUserId: signal.userId,
    kind: signal.kind === "joined" ? PRESENCE_JOINED : PRESENCE_LEFT,
    at: signal.at,
    payload: { sid: signal.sid, eventId: signal.eventId, breakout: signal.breakout },
  });

  // A second copy goes on to the seat too: the first may have kept the row and
  // failed before this, and settling a seat twice leaves it the same.
  const rows = await prisma.studioEvent.findMany({
    where: { roomId: signal.roomId, actorUserId: signal.userId, kind: { in: [...PRESENCE_KINDS] } },
    orderBy: { at: "desc" },
    take: SEAT_EVENT_LIMIT,
    select: { kind: true, at: true, payload: true },
  });
  const { connected } = foldPresence(
    rows.map(presenceEventFrom).filter((event): event is PresenceEvent => event !== null),
    now,
  );

  if (signal.kind === "left" && !connected) {
    // Gone, by the server's account — the closed tab the browser never reported.
    await prisma.studioParticipant.updateMany({
      where: { roomId: signal.roomId, userId: signal.userId, leftAt: null },
      data: { leftAt: signal.at },
    });
  } else if (signal.kind === "joined" && connected && !seat.removed) {
    // Back, by the server's account, whatever an earlier leave settled.
    await prisma.studioParticipant.updateMany({
      where: { roomId: signal.roomId, userId: signal.userId, leftAt: { not: null } },
      data: { leftAt: null },
    });
  }
  return kept ? "recorded" : "duplicate";
}

/**
 * The media room closed, so everybody in it is gone.
 *
 * Every open seat is settled. The class itself is ended only once its
 * scheduled time is over: before that, an empty room is a tutor whose
 * connection dropped, and ending it would lock them out of finishing the
 * lesson (`decideJoin` refuses an ended room for good). A breakout closing is
 * the breakout ending, not the class.
 */
async function roomFinished(signal: Extract<PresenceSignal, { kind: "finished" }>, now: Date): Promise<PresenceResult> {
  if (signal.breakout) return "ignored";
  const room = await prisma.studioRoom.findUnique({
    where: { id: signal.roomId },
    select: { status: true, session: { select: { scheduledAt: true, durationMinutes: true } } },
  });
  if (!room) return "ignored";

  const kept = await recordOnce({
    roomId: signal.roomId,
    actorUserId: null,
    kind: PRESENCE_FINISHED,
    at: signal.at,
    payload: { eventId: signal.eventId },
  });
  // Nothing here is done twice: by the second copy, somebody may be back in the room.
  if (!kept) return "duplicate";

  await prisma.studioParticipant.updateMany({
    where: { roomId: signal.roomId, joinedAt: { not: null }, leftAt: null },
    data: { leftAt: signal.at },
  });

  const over = room.session.scheduledAt.getTime() + room.session.durationMinutes * 60_000;
  if (room.status !== "ended" && now.getTime() >= over) await endStudio(signal.roomId, null, now);
  return "recorded";
}

type PresenceRow = { roomId: string; actorUserId: string | null; kind: string; at: Date; payload: unknown };

/**
 * The presence rows of these rooms: one query, unless it comes back full.
 *
 * A full read is one that was cut short, and the rows it lost can be any room's:
 * one bad line reconnecting all lesson would cost a quiet class its own. So it
 * is read again in halves, down to a room by itself.
 *
 * ponytail: one room past the limit still loses its oldest rows, so a seat that
 * joined once, at the start, reads as not measured. Read it by seat if a class
 * ever gets there.
 */
async function presenceRows(roomIds: string[]): Promise<PresenceRow[]> {
  const rows = await prisma.studioEvent.findMany({
    where: { roomId: { in: roomIds }, kind: { in: [...PRESENCE_KINDS] } },
    orderBy: { at: "desc" },
    take: ROOM_EVENT_LIMIT,
    select: { roomId: true, actorUserId: true, kind: true, at: true, payload: true },
  });
  if (rows.length < ROOM_EVENT_LIMIT || roomIds.length === 1) return rows;
  const half = Math.ceil(roomIds.length / 2);
  const halves = await Promise.all([presenceRows(roomIds.slice(0, half)), presenceRows(roomIds.slice(half))]);
  return halves.flat();
}

/**
 * Connected time per seat, for the rooms given: `roomId → userId → presence`.
 *
 * A seat the media server never reported is absent from the map, so a reader
 * says "not measured" rather than "zero minutes" — before the webhook is set
 * up, that is every seat.
 */
export async function presenceByRoom(
  rooms: ReadonlyArray<{ id: string; until: Date }>,
): Promise<Map<string, Map<string, SeatPresence>>> {
  const out = new Map<string, Map<string, SeatPresence>>();
  if (rooms.length === 0) return out;

  const grouped = new Map<string, Map<string, PresenceEvent[]>>();
  for (const row of await presenceRows(rooms.map((room) => room.id))) {
    const event = presenceEventFrom(row);
    if (!event || !row.actorUserId) continue;
    const seats = grouped.get(row.roomId) ?? new Map<string, PresenceEvent[]>();
    const events = seats.get(row.actorUserId) ?? [];
    events.push(event);
    seats.set(row.actorUserId, events);
    grouped.set(row.roomId, seats);
  }

  for (const room of rooms) {
    const seats = grouped.get(room.id);
    if (!seats) continue;
    out.set(room.id, new Map([...seats].map(([userId, events]) => [userId, foldPresence(events, room.until)])));
  }
  return out;
}

/**
 * Is LiveKit's webhook reaching us at all?
 *
 * Asked of the last class anybody was let into, anywhere: the tutor lets people
 * in from inside the room, so if the webhook works there is a connection on
 * record there. The last class and not the last day, so that a quiet week does
 * not read as a broken webhook and a broken one shows by the next class.
 */
async function webhookReporting(): Promise<boolean> {
  const admitted = await prisma.studioEvent.findFirst({
    where: { kind: ADMIT_KIND },
    orderBy: { at: "desc" },
    select: { room: { select: { events: { where: { kind: PRESENCE_JOINED }, take: 1, select: { id: true } } } } },
  });
  return (admitted?.room.events.length ?? 0) > 0;
}

type RoomSeats = {
  id: string;
  participants: ReadonlyArray<{ userId: string; joinedAt: Date | null; leftAt: Date | null }>;
};

/**
 * When each person was last in their room, `roomId → userId → when`: `now` if
 * they are in it, and no entry if they never were. Given the rooms with their
 * seats, and their presence where the caller has read it: up to `now`, or to
 * the end of a room that is over, which nobody is in.
 *
 * A seat alone cannot say. Opening the class page stamps its `joinedAt`, and
 * opening it again clears its `leftAt`, both before "Go in" is pressed, so a
 * tutor on the device check looks the same as one who is teaching. LiveKit's
 * rows decide: a seat they never mention had nobody in it. An earlier `leftAt`
 * still counts, because LiveKit's word of a pressed Leave can be lost. Only
 * while the webhook is reporting nothing at all is an open seat somebody in the
 * room.
 */
export async function lastSeenBySeat(
  rooms: ReadonlyArray<RoomSeats>,
  now: Date,
  presence?: Map<string, Map<string, SeatPresence>>,
): Promise<Map<string, Map<string, Date>>> {
  const opened = rooms.flatMap((room) =>
    room.participants.filter((seat) => seat.joinedAt).map((seat) => ({ ...seat, roomId: room.id })),
  );
  const read = presence ?? (await presenceByRoom(opened.map((seat) => ({ id: seat.roomId, until: now }))));
  const seats = opened.map((seat) => ({
    ...seat,
    seenAt: read.get(seat.roomId)?.get(seat.userId)?.lastSeenAt ?? null,
  }));
  // A seat with no rows is nobody, unless there are no rows for anybody.
  const withoutRows = seats.some((seat) => !seat.seenAt) && !(await webhookReporting()) ? now : null;

  const out = new Map<string, Map<string, Date>>();
  for (const seat of seats) {
    const seenAt = seat.seenAt ?? withoutRows;
    if (!seenAt) continue;
    const last = seat.leftAt && seat.leftAt < seenAt ? seat.leftAt : seenAt;
    out.set(seat.roomId, (out.get(seat.roomId) ?? new Map<string, Date>()).set(seat.userId, last));
  }
  return out;
}

/**
 * When a tutor was last in each room: `now` if one is in it, and no entry if
 * none ever was. Given the rooms with their tutors' seats (`lastSeenBySeat`).
 */
export async function lastSeenByRoom(rooms: ReadonlyArray<RoomSeats>, now: Date): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  for (const [roomId, seats] of await lastSeenBySeat(rooms, now)) {
    for (const last of seats.values()) {
      const latest = out.get(roomId);
      if (!latest || last > latest) out.set(roomId, last);
    }
  }
  return out;
}
