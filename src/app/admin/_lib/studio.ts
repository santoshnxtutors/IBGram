import "server-only";

import { prisma } from "@/lib/db";

import {
  classDidNotHappen,
  proposeRoomAttendance,
  type AttendanceProposal,
  type PresenceRecord,
} from "@/lib/studio/attendance";
import { providerStatus, type ProviderStatus } from "@/lib/studio/provider";

import { isMissingTableError } from "./access";
import { isMissingColumnError } from "./sessions";

/**
 * The admin wall — what is live right now.
 *
 * §5.7 asks for "real presence, not inferred status". Phase 8's live wall
 * reads `TeachingSession.status`, which says what somebody *typed*; this reads
 * `StudioParticipant`, which says who is actually in the room. The difference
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
  present: Array<{ userId: string; role: string; joinedAt: Date | null; connectionGrade: string | null }>;
  /** How many observers are watching. A count, never names, on the wall itself. */
  observerCount: number;
  /** Nobody has joined and the class should have started. */
  nobodyCame: boolean;
  /** Minutes past the start with no tutor present. Null when not applicable. */
  tutorMissingMinutes: number | null;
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

function displayName(u: { firstName: string | null; lastName: string | null; email: string } | null): string | null {
  if (!u) return null;
  return [u.firstName, u.lastName].filter(Boolean).join(" ") || u.email;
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

      const records: PresenceRecord[] = visible.map((p) => ({
        userId: p.userId,
        role: p.role,
        joinedAt: p.joinedAt,
        leftAt: p.leftAt,
        rejoinCount: p.rejoinCount,
        connectedSeconds: null,
      }));

      const session = {
        scheduledAt: room.session.scheduledAt,
        durationMinutes: room.session.durationMinutes,
      };

      const tutorHere = visible.some((p) => p.role === "tutor" && p.joinedAt && !p.leftAt);
      const started = now.getTime() - session.scheduledAt.getTime();
      const tutorMissingMinutes =
        !tutorHere && started > 0 ? Math.floor(started / 60_000) : null;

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
        present: visible
          .filter((p) => p.joinedAt && !p.leftAt)
          .map((p) => ({
            userId: p.userId,
            role: p.role,
            joinedAt: p.joinedAt,
            connectionGrade: p.connectionGrade,
          })),
        observerCount,
        nobodyCame: classDidNotHappen(records) && started > 0,
        tutorMissingMinutes,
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
