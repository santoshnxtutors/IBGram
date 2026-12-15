/**
 * Who the media server says was connected, and for how long. Pure.
 *
 * `joinedAt` and `leftAt` on a seat are what the browser said: a token was
 * fetched, Leave was pressed. A closed tab says nothing, so a student whose
 * laptop died at minute ten stayed "in the room" until the class was ended,
 * and attendance had no connected time to go on — every proposal was marked
 * uncertain. LiveKit's webhook is the server's own account: every
 * `participant_joined` and `participant_left`, signed with our API key.
 *
 * Each one is kept as a `StudioEvent` (`presence.joined` / `presence.left`),
 * append-only like the rest of the record, and folded here: connected seconds
 * per seat, and whether a connection is still open. Paired by the
 * connection's `sid`, never by arrival order — webhooks can arrive out of
 * order, and a reload opens the new connection before the old one's leave
 * lands.
 */

export const PRESENCE_JOINED = "presence.joined";
export const PRESENCE_LEFT = "presence.left";
/** The media room closed: everybody is gone. */
export const PRESENCE_FINISHED = "presence.room_finished";
export const PRESENCE_KINDS = [PRESENCE_JOINED, PRESENCE_LEFT] as const;

const PREFIX = "ibgram-";

/**
 * `ibgram-<roomId>` (`providerRoomName`), or a breakout's
 * `ibgram-<roomId>-b<n>`, back to the Studio room id. Time in a breakout is
 * time in the class, so it is filed under the class's room.
 */
export function roomIdFromProviderName(
  name: string | null | undefined,
): { roomId: string; breakout: boolean } | null {
  if (!name || !name.startsWith(PREFIX)) return null;
  const rest = name.slice(PREFIX.length);
  const breakout = /^(.+)-b\d+$/.exec(rest);
  const roomId = breakout?.[1] ?? rest;
  if (!roomId || roomId.length > 64) return null;
  return { roomId, breakout: Boolean(breakout) };
}

export type PresenceSignal =
  | {
      kind: "joined" | "left";
      roomId: string;
      breakout: boolean;
      /** The room identity, which is the user id (`provider.ts`). */
      userId: string;
      /** This connection; a reconnect is a new one. */
      sid: string;
      at: Date;
      /** LiveKit's own event id, so a redelivered webhook is recorded once. */
      eventId: string;
    }
  | { kind: "finished"; roomId: string; breakout: boolean; at: Date; eventId: string };

/** The slice of `WebhookEvent` read here. Structural, so this file imports no SDK. */
export type WebhookLike = {
  event: string;
  id: string;
  createdAt?: bigint | number;
  room?: { name?: string } | null;
  participant?: {
    sid?: string;
    identity?: string;
    joinedAt?: bigint | number;
    joinedAtMs?: bigint | number;
  } | null;
};

/**
 * A verified webhook event as something this app records, or null.
 *
 * Only the three that say who is connected. Track and egress events, and any
 * room that is not one of ours (another app on the same LiveKit project), are
 * not presence. A connection that never completed (`connection_aborted`) is a
 * leave: it closes whatever it opened, and opened nothing if it never joined.
 */
export function presenceSignal(event: WebhookLike, now: Date): PresenceSignal | null {
  const room = roomIdFromProviderName(event.room?.name);
  if (!room || !event.id || event.id.length > 128) return null;
  const sent = Number(event.createdAt ?? 0) * 1000;
  const at = sent > 0 ? new Date(sent) : now;

  if (event.event === "room_finished") return { kind: "finished", ...room, at, eventId: event.id };

  const joined = event.event === "participant_joined";
  if (!joined && event.event !== "participant_left" && event.event !== "participant_connection_aborted") return null;

  const participant = event.participant;
  const userId = participant?.identity;
  const sid = participant?.sid;
  if (!userId || !sid || userId.length > 128 || sid.length > 128) return null;

  if (joined) {
    // The SFU's own join time, to the millisecond where it gives one.
    const ms = Number(participant.joinedAtMs ?? 0) || Number(participant.joinedAt ?? 0) * 1000;
    return { kind: "joined", ...room, userId, sid, at: ms > 0 ? new Date(ms) : at, eventId: event.id };
  }
  return { kind: "left", ...room, userId, sid, at, eventId: event.id };
}

export type PresenceEvent = { kind: string; sid: string; at: Date };

export type SeatPresence = {
  /** Seconds connected: each join to its own leave, an open one up to `until`, overlaps counted once. */
  connectedSeconds: number;
  /** A connection is still open. */
  connected: boolean;
  /** When a connection was last open: `until` while one still is, null if none ever was. */
  lastSeenAt: Date | null;
  /** Anything was heard from the media server at all. False = not measured, never zero. */
  measured: boolean;
};

/**
 * One seat's connections, folded.
 *
 * Overlaps are counted once: moving into a breakout opens the breakout
 * connection a moment before the main room's closes, and that moment is not
 * two people.
 */
export function foldPresence(events: readonly PresenceEvent[], until: Date): SeatPresence {
  const opened = new Map<string, number>();
  const closed = new Map<string, number>();
  for (const event of events) {
    const at = event.at.getTime();
    if (event.kind === PRESENCE_JOINED) opened.set(event.sid, Math.min(opened.get(event.sid) ?? at, at));
    else if (event.kind === PRESENCE_LEFT) closed.set(event.sid, Math.max(closed.get(event.sid) ?? at, at));
  }

  const end = until.getTime();
  let connected = false;
  let lastSeen = Number.NEGATIVE_INFINITY;
  const spans: Array<[number, number]> = [];
  for (const [sid, start] of opened) {
    const stop = closed.get(sid);
    if (stop === undefined) connected = true;
    const finish = Math.min(stop ?? end, end);
    lastSeen = Math.max(lastSeen, finish);
    if (finish > start) spans.push([start, finish]);
  }
  spans.sort((a, b) => a[0] - b[0]);

  let ms = 0;
  let reached = Number.NEGATIVE_INFINITY;
  for (const [start, finish] of spans) {
    const from = Math.max(start, reached);
    if (finish > from) ms += finish - from;
    reached = Math.max(reached, finish);
  }

  const measured = opened.size > 0;
  return { connectedSeconds: Math.round(ms / 1000), connected, lastSeenAt: measured ? new Date(lastSeen) : null, measured };
}

/** A stored presence row back to what the fold reads, or null if it is not one. */
export function presenceEventFrom(row: { kind: string; at: Date; payload: unknown }): PresenceEvent | null {
  if (row.kind !== PRESENCE_JOINED && row.kind !== PRESENCE_LEFT) return null;
  const payload = row.payload && typeof row.payload === "object" ? (row.payload as Record<string, unknown>) : {};
  return typeof payload.sid === "string" && payload.sid ? { kind: row.kind, sid: payload.sid, at: row.at } : null;
}
