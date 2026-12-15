import "server-only";

import { prisma } from "@/lib/db";

import {
  classDidNotHappen,
  proposeRoomAttendance,
  type AttendanceProposal,
  type PresenceRecord,
} from "@/lib/studio/attendance";
import { lastSeenBySeat, presenceByRoom } from "@/lib/studio/presence-store";
import { providerStatus, type ProviderStatus } from "@/lib/studio/provider";
import { WHISPER_KIND, WHISPER_PAGE_LIMIT, whisperLineFrom, type WhisperLine } from "@/lib/studio/whisper";

import { isMissingTableError } from "./access";
import { recordAccess } from "./audit";
import { isMissingColumnError } from "./sessions";
import { isPlaceholderUserId } from "./threads";

/**
 * The admin wall — what is live right now.
 *
 * §5.7 asks for "real presence, not inferred status". Phase 8's live wall
 * reads `TeachingSession.status`, which says what somebody *typed*; this reads
 * who LiveKit had in the room, seat by seat (`lastSeenBySeat`), the same
 * evidence the two classroom alarms go by. A `StudioParticipant` seat alone
 * is stamped when the class page opens, before anybody goes in. The difference
 * matters most in the case ops cares about: a class marked `scheduled` that
 * nobody joined looks healthy on the old wall and empty on this one.
 */

export const WALL_CAP = 100;

export type WallRow = {
  roomId: string;
  sessionId: string;
  subject: string;
  tutorName: string;
  studentName: string | null;
  scheduledAt: Date;
  durationMinutes: number;
  status: string;
  openedAt: Date | null;
  startedAt: Date | null;
  /** Visible participants only — an invisible observer is never on the wall. */
  present: Array<{
    userId: string;
    role: string;
    joinedAt: Date | null;
    connectionGrade: string | null;
    /** Whole minutes connected, by LiveKit's count; since the seat was opened where it has none. */
    minutesIn: number;
  }>;
  /** How many observers are watching. A count, never names, on the wall itself. */
  observerCount: number;
  /** Nobody has joined and the class should have started. */
  nobodyCame: boolean;
  /** Minutes past the start with no tutor present. Null when not applicable. */
  tutorMissingMinutes: number | null;
  /** Minutes past the start with the class's student never in the room. Null when not applicable. */
  studentMissingMinutes: number | null;
  /** The tutor's whispers nobody from the team has read yet. */
  unreadWhispers: number;
  attendance: AttendanceProposal[];
};

export type StudioWall = {
  rows: WallRow[];
  total: number;
  capped: boolean;
  provider: ProviderStatus;
  /** Set when migration phase11/001 has not run; the page says so. */
  unavailable: boolean;
};

const EMPTY: StudioWall = {
  rows: [],
  total: 0,
  capped: false,
  provider: providerStatus(),
  unavailable: true,
};

/**
 * Unread tutor whispers per room, for the rooms on the wall.
 *
 * Read means a staff read of the channel (the `AccessLog` row
 * `readWhispersAction` writes) or a staff reply, at or after the line. The
 * database counts, a room at a time: read back here under one ceiling, a class
 * with a thousand lines hid every other class's count. One query, and the
 * reads are looked through only back to the oldest tutor line.
 */
async function unreadWhispers(roomIds: string[]): Promise<Map<string, number>> {
  if (roomIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<Array<{ roomId: string; unread: number }>>`
    WITH whispers AS (
      SELECT "roomId", "at", "payload"->>'from' AS sender
      FROM "StudioEvent"
      WHERE "roomId" = ANY(${roomIds}::text[]) AND "kind" = ${WHISPER_KIND}
    ), seen AS (
      SELECT "roomId", MAX("at") AS "at"
      FROM (
        SELECT "roomId", "at" FROM whispers WHERE sender = 'staff'
        UNION ALL
        SELECT "meta"->>'roomId', "createdAt" FROM "AccessLog"
        WHERE "kind" = 'thread.read'
          AND "meta"->>'roomId' = ANY(${roomIds}::text[])
          AND "createdAt" >= (SELECT MIN("at") FROM whispers WHERE sender = 'tutor')
          AND "meta"->>'surface' = 'studio.whisper'
      ) AS reads
      GROUP BY "roomId"
    )
    SELECT whispers."roomId", COUNT(*)::int AS "unread"
    FROM whispers LEFT JOIN seen ON seen."roomId" = whispers."roomId"
    WHERE whispers.sender = 'tutor' AND (seen."at" IS NULL OR whispers."at" > seen."at")
    GROUP BY whispers."roomId"`;
  return new Map(rows.map((row) => [row.roomId, row.unread]));
}

/** In the room at `now`: `lastSeenBySeat` gives `now` itself for a seat somebody is in. */
function inRoom(seen: Map<string, Map<string, Date>>, roomId: string, userId: string, now: Date): boolean {
  return seen.get(roomId)?.get(userId)?.getTime() === now.getTime();
}

function displayName(u: { firstName: string | null; lastName: string | null; email: string } | null): string | null {
  if (!u) return null;
  return [u.firstName, u.lastName].filter(Boolean).join(" ") || u.email;
}

/** Measured seconds, or null — never a zero for a seat the server never reported. */
function measuredSeconds(seat: { connectedSeconds: number; measured: boolean } | undefined): number | null {
  return seat?.measured ? seat.connectedSeconds : null;
}

/**
 * Rooms worth watching: open, live, or scheduled to have started recently.
 *
 * The window matters. A wall showing every room ever is not a wall, and one
 * showing only `live` rooms hides the single case ops most needs — the class
 * that should be running and is not.
 */
export async function loadStudioWall(now: Date = new Date()): Promise<StudioWall> {
  const since = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  const until = new Date(now.getTime() + 60 * 60 * 1000);

  try {
    const where = {
      OR: [
        { status: { in: ["open", "live"] } },
        { session: { scheduledAt: { gte: since, lte: until } } },
      ],
    };

    const [rooms, total] = await Promise.all([
      prisma.studioRoom.findMany({
        where,
        orderBy: [{ session: { scheduledAt: "asc" } }],
        take: WALL_CAP,
        select: {
          id: true,
          status: true,
          openedAt: true,
          startedAt: true,
          endedAt: true,
          sessionId: true,
          session: {
            select: {
              subject: true,
              scheduledAt: true,
              durationMinutes: true,
              tutor: { select: { displayName: true } },
              student: { select: { firstName: true, lastName: true, email: true } },
            },
          },
          participants: {
            select: {
              userId: true,
              role: true,
              invisible: true,
              joinedAt: true,
              leftAt: true,
              rejoinCount: true,
              connectionGrade: true,
            },
          },
        },
      }),
      prisma.studioRoom.count({ where }),
    ]);

    /**
     * Connected time by the media server's own account (the LiveKit webhook),
     * up to the class's end or now. Seats it never reported stay unmeasured,
     * so a proposal says so instead of guessing from join to leave.
     */
    const [presence, unread] = await Promise.all([
      presenceByRoom(
        rooms.map((room) => ({
          id: room.id,
          until: room.endedAt && room.endedAt < now ? room.endedAt : now,
        })),
      ),
      unreadWhispers(rooms.map((room) => room.id)),
    ]);
    /**
     * Who is in each room, from the rows just read. A seat cannot say: opening
     * the class page stamps `joinedAt` before "Go in", so going by it the wall
     * showed a tutor teaching while the alarm said, rightly, that nobody was.
     */
    const seen = await lastSeenBySeat(rooms, now, presence);

    const rows: WallRow[] = rooms.map((room) => {
      /**
       * Observers are counted, never listed.
       *
       * The wall is read by operators who are not necessarily the ones
       * observing, and naming a colleague beside a family's lesson invites a
       * conversation the audit log is the right place for. The names are in
       * `AccessLog`, where they belong.
       */
      const visible = room.participants.filter((p) => !p.invisible);
      const observerCount = room.participants.length - visible.length;

      const came = (p: { userId: string }) => seen.get(room.id)?.has(p.userId) ?? false;
      const here = (p: { userId: string }) => inRoom(seen, room.id, p.userId, now);
      const connected = (p: { userId: string }) => measuredSeconds(presence.get(room.id)?.get(p.userId));

      const records: PresenceRecord[] = visible.map((p) => ({
        userId: p.userId,
        role: p.role,
        // A seat nobody went in from is a seat nobody joined from.
        joinedAt: came(p) ? p.joinedAt : null,
        leftAt: p.leftAt,
        rejoinCount: p.rejoinCount,
        connectedSeconds: connected(p),
      }));

      const session = {
        scheduledAt: room.session.scheduledAt,
        durationMinutes: room.session.durationMinutes,
      };

      const tutorHere = visible.some((p) => p.role === "tutor" && here(p));
      const started = now.getTime() - session.scheduledAt.getTime();
      const tutorMissingMinutes =
        !tutorHere && started > 0 ? Math.floor(started / 60_000) : null;
      // Never joined at all, after the start — the other half of "who is missing".
      const studentCame = visible.some((p) => p.role === "student" && came(p));
      const studentMissingMinutes =
        room.session.student && !studentCame && started > 0 ? Math.floor(started / 60_000) : null;

      return {
        roomId: room.id,
        sessionId: room.sessionId,
        subject: room.session.subject,
        tutorName: room.session.tutor?.displayName ?? "—",
        studentName: displayName(room.session.student),
        scheduledAt: session.scheduledAt,
        durationMinutes: session.durationMinutes,
        status: room.status,
        openedAt: room.openedAt,
        startedAt: room.startedAt,
        present: visible.filter(here).map((p) => {
          // The page can be open long before "Go in": measured time where there is any.
          const seconds = connected(p) ?? (p.joinedAt ? (now.getTime() - p.joinedAt.getTime()) / 1000 : 0);
          return {
            userId: p.userId,
            role: p.role,
            joinedAt: p.joinedAt,
            connectionGrade: p.connectionGrade,
            minutesIn: Math.max(0, Math.floor(seconds / 60)),
          };
        }),
        observerCount,
        nobodyCame: classDidNotHappen(records) && started > 0,
        tutorMissingMinutes,
        studentMissingMinutes,
        unreadWhispers: unread.get(room.id) ?? 0,
        attendance: proposeRoomAttendance(records, session, now, {
          invisibleUserIds: room.participants.filter((p) => p.invisible).map((p) => p.userId),
        }),
      };
    });

    return {
      rows,
      total,
      // Said out loud on the page. A wall that silently shows the first
      // hundred of three hundred live rooms is a wall that lies.
      capped: total > rows.length,
      provider: providerStatus(),
      unavailable: false,
    };
  } catch (error) {
    /**
     * `StudioRoom` arrives with migration phase11/001 — P2021 until it runs,
     * and P2022 if the schema is applied but a column is missing. Matched by
     * code, never by message text. Without this the wall 500s on every
     * environment that has not migrated, which is all of them today.
     */
    if (isMissingTableError(error) || isMissingColumnError(error)) return EMPTY;
    throw error;
  }
}

export type SessionRoomPresence = {
  roomId: string;
  /** Roles of the visible seats in the room now — the wall's own "present". */
  present: string[];
};

/**
 * Who is in the Studio room of each class, by class id.
 *
 * For the Sessions page's "Running now" list, which infers running from a
 * status and a clock: beside each row, what the room itself says. A class
 * with no entry has no Studio room — nobody has opened it, or it is taught
 * on an outside meeting link.
 */
export async function studioPresenceForSessions(
  sessionIds: readonly string[],
): Promise<Map<string, SessionRoomPresence>> {
  if (sessionIds.length === 0) return new Map();
  try {
    const rooms = await prisma.studioRoom.findMany({
      where: { sessionId: { in: [...sessionIds] } },
      select: {
        id: true,
        sessionId: true,
        participants: {
          where: { invisible: false, joinedAt: { not: null }, leftAt: null },
          select: { userId: true, role: true, joinedAt: true, leftAt: true },
        },
      },
    });
    // A seat is open from the moment the class page is. Who is in the room is
    // LiveKit's to say, as on the wall.
    const now = new Date();
    const seen = await lastSeenBySeat(rooms, now);
    return new Map(
      rooms.map((room) => [
        room.sessionId,
        {
          roomId: room.id,
          present: room.participants.filter((p) => inRoom(seen, room.id, p.userId, now)).map((p) => p.role),
        },
      ]),
    );
  } catch (error) {
    // Same pre-migration degrade as the wall: no rooms, rather than a 500.
    if (isMissingTableError(error) || isMissingColumnError(error)) return new Map();
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* The classroom record — one class, for a dispute                            */
/* -------------------------------------------------------------------------- */

/** A ceiling on the timeline. An hour's lesson is a few hundred rows at most. */
export const RECORD_EVENT_LIMIT = 500;

export type RecordSeat = {
  userId: string;
  name: string;
  role: string;
  joinedAt: Date | null;
  leftAt: Date | null;
  rejoinCount: number;
  /** Minutes connected by the media server's account; null = not measured. */
  connectedMinutes: number | null;
};

/** One row of the room's event stream: what, who, when — never its payload. */
export type RecordEvent = { id: string; kind: string; actor: string; at: Date };

export type ClassroomRecord =
  | { state: "none" }
  | { state: "unavailable" }
  | {
      state: "ok";
      roomId: string;
      status: string;
      openedAt: Date | null;
      endedAt: Date | null;
      seats: RecordSeat[];
      /** Invisible observers, counted. Their names are in the access log. */
      observerCount: number;
      events: RecordEvent[];
      eventTotal: number;
      whisperCount: number;
    };

function personName(
  user: { firstName: string | null; lastName: string | null; username: string | null } | null,
  role: string,
): string {
  const full = [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim();
  return full || user?.username || role;
}

/**
 * What the Studio recorded of one class: every seat with its join, leave,
 * reconnects and connected time, and the room's event stream as kind, actor
 * and time.
 *
 * The answer to "was my child actually taught for the hour?" Payloads are
 * never selected — a board snapshot is the lesson's content, a chat line is
 * the family's words — so nothing here can render one. Whispers are counted;
 * their text is `readClassroomWhispers`'s, which logs the read first.
 */
export async function loadClassroomRecord(sessionId: string, now: Date = new Date()): Promise<ClassroomRecord> {
  try {
    const room = await prisma.studioRoom.findUnique({
      where: { sessionId },
      select: {
        id: true,
        status: true,
        openedAt: true,
        endedAt: true,
        participants: {
          orderBy: { joinedAt: "asc" },
          select: {
            userId: true,
            role: true,
            invisible: true,
            joinedAt: true,
            leftAt: true,
            rejoinCount: true,
            user: { select: { firstName: true, lastName: true, username: true } },
          },
        },
      },
    });
    if (!room) return { state: "none" };

    const until = room.endedAt && room.endedAt < now ? room.endedAt : now;
    const [rows, eventTotal, whisperCount, presence] = await Promise.all([
      prisma.studioEvent.findMany({
        where: { roomId: room.id },
        orderBy: { at: "asc" },
        take: RECORD_EVENT_LIMIT,
        select: { id: true, kind: true, actorUserId: true, at: true },
      }),
      prisma.studioEvent.count({ where: { roomId: room.id } }),
      prisma.studioEvent.count({ where: { roomId: room.id, kind: WHISPER_KIND } }),
      presenceByRoom([{ id: room.id, until }]),
    ]);

    const connected = presence.get(room.id);
    const visible = room.participants.filter((p) => !p.invisible);
    const actors = new Map(
      room.participants.map((p) => [
        p.userId,
        // An observer acted unseen; the record says the team did, and the
        // access log says who.
        p.invisible ? "Team observer" : `${personName(p.user, p.role)} (${p.role})`,
      ]),
    );

    return {
      state: "ok",
      roomId: room.id,
      status: room.status,
      openedAt: room.openedAt,
      endedAt: room.endedAt,
      seats: visible.map((p) => {
        const seat = connected?.get(p.userId);
        return {
          userId: p.userId,
          name: personName(p.user, p.role),
          role: p.role,
          joinedAt: p.joinedAt,
          leftAt: p.leftAt,
          rejoinCount: p.rejoinCount,
          connectedMinutes: seat?.measured ? Math.round(seat.connectedSeconds / 60) : null,
        };
      }),
      observerCount: room.participants.length - visible.length,
      events: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        actor: row.actorUserId ? (actors.get(row.actorUserId) ?? "Somebody without a seat") : "The system",
        at: row.at,
      })),
      eventTotal,
      whisperCount,
    };
  } catch (error) {
    if (isMissingTableError(error) || isMissingColumnError(error)) return { state: "unavailable" };
    throw error;
  }
}

/**
 * The whispers' text, for a staff member who asked to read it.
 *
 * The `AccessLog` row is written first and the text is returned only if it
 * was: a read this page cannot account for is a read it does not make. Filed
 * under the same surface as a read from inside the class, so it also marks
 * the wall's unread count as read.
 */
export async function readClassroomWhispers(
  roomId: string,
  reader: { userId: string; staffId: string; username: string },
): Promise<WhisperLine[] | null> {
  const logged = await recordAccess({
    kind: "thread.read",
    outcome: "ok",
    userId: isPlaceholderUserId(reader.userId) ? null : reader.userId,
    meta: {
      surface: "studio.whisper",
      roomId,
      via: "admin.session",
      staffId: reader.staffId,
      actorUsername: reader.username,
    },
  });
  if (!logged) return null;

  // Newest first with the ceiling, then turned round: past it the oldest
  // lines drop off, not the end of the conversation.
  const rows = await prisma.studioEvent.findMany({
    where: { roomId, kind: WHISPER_KIND },
    orderBy: { at: "desc" },
    take: WHISPER_PAGE_LIMIT,
    select: { id: true, kind: true, payload: true, at: true },
  });
  return rows
    .reverse()
    .map((row) => whisperLineFrom(row))
    .filter((line): line is WhisperLine => line !== null);
}
