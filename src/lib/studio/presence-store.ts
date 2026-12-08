import "server-only";

import { prisma } from "@/lib/db";

import { endStudio } from "./join";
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
 * redelivers a webhook that did not get a 2xx. A seat's `leftAt` is settled
 * only when the fold says no connection of theirs is still open, so the late
 * leave of the connection a reload replaced cannot mark somebody gone who is
 * sitting in the class.
 */

/** A seat's presence rows is a handful a lesson; this is a ceiling, not a page. */
const SEAT_EVENT_LIMIT = 500;

export type PresenceResult = "recorded" | "duplicate" | "ignored";

async function seen(roomId: string, kind: string, eventId: string): Promise<boolean> {
  const row = await prisma.studioEvent.findFirst({
    where: { roomId, kind, payload: { path: ["eventId"], equals: eventId } },
    select: { id: true },
  });
  return row !== null;
}

export async function recordPresence(signal: PresenceSignal, now = new Date()): Promise<PresenceResult> {
  if (signal.kind === "finished") return roomFinished(signal, now);

  const seat = await prisma.studioParticipant.findUnique({
    where: { roomId_userId: { roomId: signal.roomId, userId: signal.userId } },
    select: { removed: true },
  });
  // Somebody with no seat in the class: not ours to record.
  if (!seat) return "ignored";

  const kind = signal.kind === "joined" ? PRESENCE_JOINED : PRESENCE_LEFT;
  if (await seen(signal.roomId, kind, signal.eventId)) return "duplicate";

  await prisma.studioEvent.create({
    data: {
      roomId: signal.roomId,
      actorUserId: signal.userId,
      kind,
      at: signal.at,
      payload: { sid: signal.sid, eventId: signal.eventId, breakout: signal.breakout },
    },
  });

  const rows = await prisma.studioEvent.findMany({
    where: { roomId: signal.roomId, actorUserId: signal.userId, kind: { in: [...PRESENCE_KINDS] } },
    orderBy: { at: "asc" },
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
  return "recorded";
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
  if (await seen(signal.roomId, PRESENCE_FINISHED, signal.eventId)) return "duplicate";

  await prisma.studioEvent.create({
    data: { roomId: signal.roomId, actorUserId: null, kind: PRESENCE_FINISHED, at: signal.at, payload: { eventId: signal.eventId } },
  });
  await prisma.studioParticipant.updateMany({
    where: { roomId: signal.roomId, joinedAt: { not: null }, leftAt: null },
    data: { leftAt: signal.at },
  });

  const over = room.session.scheduledAt.getTime() + room.session.durationMinutes * 60_000;
  if (room.status !== "ended" && now.getTime() >= over) await endStudio(signal.roomId, null, now);
  return "recorded";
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

  const rows = await prisma.studioEvent.findMany({
    where: { roomId: { in: rooms.map((room) => room.id) }, kind: { in: [...PRESENCE_KINDS] } },
    orderBy: { at: "asc" },
    take: SEAT_EVENT_LIMIT * 4,
    select: { roomId: true, actorUserId: true, kind: true, at: true, payload: true },
  });

  const grouped = new Map<string, Map<string, PresenceEvent[]>>();
  for (const row of rows) {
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
