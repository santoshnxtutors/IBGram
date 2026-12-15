import "server-only";

import { prisma } from "@/lib/db";

import { doorsCloseAt, doorsOpenAt } from "./tokens";

/**
 * Making a room exist for a class.
 *
 * Nothing else creates `StudioRoom` rows, and until this existed every join
 * refused — `joinStudio` looks the room up by `sessionId`, finds nothing, and
 * answers "this class is not on your timetable". A classroom with no
 * provisioning is a classroom nobody can ever enter.
 *
 * ## At booking where it can be, and again at every join
 *
 * Idempotent, so it is called twice on purpose. A class started from a chat
 * thread, and a demo booked into a free slot or by the admin desk
 * (`demo-booking.ts`), are provisioned the moment they exist, so the student's
 * schedule can say "your tutor has not joined" as a fact rather than a guess
 * (`hasStudioRoom`). `joinStudio` calls it again on arrival, which covers every
 * class made any other way. What this writes is two database rows: the
 * provider's room — the thing with a cost and a room limit — is opened only in
 * `join.ts`, on the first join.
 *
 * ## It does not decide who may enter
 *
 * This writes the participant rows; `decideJoin` reads them and decides. The
 * separation matters: provisioning runs for anybody who hits the URL, so if it
 * also granted access, hitting a stranger's class URL would enrol you in it.
 * A user who is neither the tutor nor the student gets no row here, and
 * `decideJoin` then refuses them with the same sentence a non-existent room
 * gets.
 */

/**
 * Prisma's codes for "this table or column is not there yet".
 *
 * Matched by code, never by message: the message is localised and reworded
 * between Prisma releases, and a guard that stops working after a patch
 * upgrade because a string changed is worse than no guard. A raw query against
 * a missing relation does NOT surface as P2021 — Prisma reports P2010 and puts
 * the SQLSTATE in `meta.code` — so both shapes are checked.
 */
const NOT_MIGRATED = new Set(["P2021", "P2022", "42P01", "42703"]);

/**
 * "That row you are pointing at does not exist."
 *
 * `StudioParticipant.userId` is a foreign key to `User`, and the admin
 * console's cutover owner signs in with an `env:` identity and no `User`
 * record at all (`access.ts` builds one), which is why `audit.ts` already
 * nulls it out before writing an `AuditLog`. Caught rather than pre-queried,
 * so the ordinary case costs one statement instead of two — and caught by
 * CODE, like everything else here.
 *
 * Caught, but it cannot rescue a caller's transaction: Postgres has aborted
 * it by the time the failure becomes "no-user", so the caller's next
 * statement — `mutate`'s audit insert — fails anyway. That is why both
 * console actions refuse an `env:` id before they open one.
 */
const NO_SUCH_USER = new Set(["P2003", "23503"]);

/** "Somebody else wrote that row first." */
const ALREADY_THERE = new Set(["P2002", "23505"]);

/** Every slot Prisma puts a code in, for one error and one set of codes. */
function hasCode(error: unknown, codes: ReadonlySet<string>): boolean {
  const candidate = error as { code?: unknown; meta?: { code?: unknown }; cause?: { code?: unknown } } | null;
  for (const code of [candidate?.code, candidate?.meta?.code, candidate?.cause?.code]) {
    if (typeof code === "string" && codes.has(code)) return true;
  }
  return false;
}

export function isStudioNotMigrated(error: unknown): boolean {
  return hasCode(error, NOT_MIGRATED);
}

export type ProvisionResult =
  | { ok: true; roomId: string }
  /** The class does not exist, or has no student yet. Caller refuses uniformly. */
  | { ok: false }
  /**
   * The Phase 11 migration has not been applied on this database.
   *
   * Distinguished from a plain refusal because the two need completely
   * different people to do completely different things, and because without
   * this branch the first `studioRoom` query throws P2021 and **500s the
   * classroom page** — a blank error screen for a student whose lesson is
   * starting, caused by an operational step nobody told them about.
   */
  | { ok: false; notMigrated: true };

/**
 * Only the tutor and the student are provisioned automatically.
 *
 * `parent` and `staff` rows are NOT created here. A parent joining, or an
 * operations observer dropping in, is a deliberate act somebody takes — adding
 * them automatically would put a silent fourth person in every lesson.
 */

export async function ensureStudioRoom(sessionId: string): Promise<ProvisionResult> {
  const session = await prisma.teachingSession.findUnique({
    where: { id: sessionId },
    select: {
      id: true,
      status: true,
      studentId: true,
      tutor: { select: { userId: true } },
    },
  });

  if (!session) return { ok: false };

  /**
   * A cancelled class gets no room.
   *
   * Without this a stale calendar invite opens a working classroom for a
   * lesson that was called off, and the student sits in it waiting. Refusing
   * here means they get the timetable page instead, which tells them the
   * truth.
   */
  if (session.status === "cancelled" || session.status === "rescheduled") return { ok: false };

  /**
   * A tutor with no login account cannot be put in a room.
   *
   * Most tutors are admin-created records and only some have claimed a
   * dashboard login. `StudioParticipant.userId` is a foreign key to `User`, so
   * a tutor without one would make this write fail — and the right outcome is
   * the honest refusal, not a half-built room the student can enter alone.
   */
  const tutorUserId = session.tutor?.userId;
  if (!tutorUserId || !session.studentId) return { ok: false };

  /**
   * `upsert` on the unique `sessionId`, so two people pressing Join at the
   * same instant produce one room. Prisma runs it as a read and then an insert,
   * so the one who loses the race still gets a unique-constraint error, and a
   * 500 instead of their classroom: the winner's room is the one to use.
   */
  let room: { id: string };
  try {
    room = await prisma.studioRoom
      .upsert({
        where: { sessionId },
        create: { sessionId, provider: "livekit", status: "scheduled" },
        update: {},
        select: { id: true },
      })
      .catch((error: unknown) => {
        if (!hasCode(error, ALREADY_THERE)) throw error;
        return prisma.studioRoom.findUniqueOrThrow({ where: { sessionId }, select: { id: true } });
      });
  } catch (error) {
    if (isStudioNotMigrated(error)) return { ok: false, notMigrated: true };
    throw error;
  }

  /**
   * Both participants, idempotently.
   *
   * `createMany` with `skipDuplicates` rather than two upserts: the pair is
   * written once and a rejoin skips both rows without a read. Crucially it
   * does NOT touch an existing row — `joinedAt`, `leftAt` and `rejoinCount`
   * are the attendance record, and an update here would reset somebody's
   * history every time they reloaded the page.
   */
  try {
    await prisma.studioParticipant.createMany({
      data: [
        { roomId: room.id, userId: tutorUserId, role: "tutor" },
        { roomId: room.id, userId: session.studentId, role: "student" },
      ],
      skipDuplicates: true,
    });
  } catch (error) {
    if (isStudioNotMigrated(error)) return { ok: false, notMigrated: true };
    throw error;
  }

  return { ok: true, roomId: room.id };
}

/**
 * A Prisma client or an open transaction. The observer row is written inside
 * `mutate`'s transaction by its callers, so that a grant whose audit entry
 * fails to write is a grant that never happened.
 */
type StudioDb = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

export type ObserverResult =
  | {
      ok: true;
      /**
       * The class this room belongs to, so the caller can send them to the
       * classroom. Read off the row rather than accepted from the caller:
       * `/studio` is keyed by `sessionId` and this is keyed by `roomId`, and a
       * caller passing both could pair room A with session B — an observer row
       * in one lesson and a redirect into another.
       */
      sessionId: string;
    }
  | {
      ok: false;
      /**
       * `closed` covers every clock and lifecycle refusal together, because
       * the operator's next move is the same for all of them: there is nothing
       * to watch. `no-user` is the `env:` cutover owner. See `NO_SUCH_USER`.
       * `already-visible` only ever answers an invisible request — see the
       * last check in `addStudioObserver`.
       */
      reason: "no-room" | "no-user" | "closed" | "not-migrated" | "already-visible";
    };

/**
 * Add an operations observer to a room, visibly or invisibly.
 *
 * Separate from `ensureStudioRoom` because this is never automatic. An
 * invisible observer carries the same obligation as reading somebody's
 * conversation — invisible to the room, never invisible to the audit — and
 * `joinStudio` writes the `AccessLog` row when they actually arrive.
 *
 * ## Why it refuses a room nobody could enter
 *
 * The row has to exist BEFORE the join, because `decideJoin` reads it to
 * decide — so this is the only place that can tell the difference between an
 * observer and a phantom. Two things go wrong if it writes one regardless:
 *
 *   1. the admin wall counts `invisible` ROWS, not arrivals, so a watch that
 *      could never land says "1 observer(s) watching" beside a family's
 *      lesson for ever, and nobody is there;
 *   2. the operator is sent to a classroom that refuses them, which reads as
 *      a broken button rather than as a closed room.
 *
 * The window itself is not re-decided here: `doorsOpenAt` and `doorsCloseAt`
 * are the same two functions `decideJoin` applies, so the two cannot drift.
 * Identity is still entirely `decideJoin`'s to rule on — this writes a row and
 * grants nothing, exactly as `ensureStudioRoom` does.
 */
export async function addStudioObserver(
  roomId: string,
  userId: string,
  options: { invisible: boolean; now?: Date },
  db: StudioDb = prisma,
): Promise<ObserverResult> {
  const now = options.now ?? new Date();

  let room: {
    sessionId: string;
    status: string;
    session: { scheduledAt: Date; durationMinutes: number };
  } | null;

  try {
    room = await db.studioRoom.findUnique({
      where: { id: roomId },
      select: {
        sessionId: true,
        status: true,
        session: { select: { scheduledAt: true, durationMinutes: true } },
      },
    });
  } catch (error) {
    if (isStudioNotMigrated(error)) return { ok: false, reason: "not-migrated" };
    throw error;
  }

  if (!room) return { ok: false, reason: "no-room" };

  if (
    room.status === "ended" ||
    now.getTime() < doorsOpenAt(room.session).getTime() ||
    now.getTime() > doorsCloseAt(room.session).getTime()
  ) {
    return { ok: false, reason: "closed" };
  }

  try {
    await db.studioParticipant.createMany({
      data: [{ roomId, userId, role: "staff", invisible: options.invisible }],
      /**
       * A second watch of the same room must not touch the first row.
       * `joinedAt`, `leftAt` and `rejoinCount` are this observer's own
       * attendance record, and an update here would reset it every time
       * somebody pressed the button again.
       */
      skipDuplicates: true,
    });
  } catch (error) {
    if (isStudioNotMigrated(error)) return { ok: false, reason: "not-migrated" };
    // The room is known to exist by now, so the only foreign key left to fail
    // is the user's.
    if (hasCode(error, NO_SUCH_USER)) return { ok: false, reason: "no-user" };
    throw error;
  }

  /**
   * A seat the room has seen is never hidden again.
   *
   * `skipDuplicates` keeps whatever row was already there. Without this,
   * somebody who joined visibly and then pressed "Watch invisibly" would be
   * answered `ok` and sent in through their visible seat — seen by the room
   * and able to speak — while the button and the audit entry both said
   * invisible. Any visible seat, not only a staff one: a staff member who
   * also teaches this class is not hidden from it either.
   *
   * Only an invisible request is refused. A visible one landing on a visible
   * seat is somebody going back in, and one stepping out of an invisible seat
   * is promoted by `joinStudioRoomAction`.
   */
  if (options.invisible) {
    const seen = await db.studioParticipant.count({ where: { roomId, userId, invisible: false } });
    if (seen > 0) return { ok: false, reason: "already-visible" };
  }

  return { ok: true, sessionId: room.sessionId };
}
