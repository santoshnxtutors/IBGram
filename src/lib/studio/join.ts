import "server-only";

import { prisma } from "@/lib/db";

import { admittedTo } from "./admission";
import { endBreakoutRooms } from "./breakout-rooms";
import { parentMayStay } from "./parent-seat";
import { getProvider, ProviderUnavailable, providerRoomName, providerStatus, ensureProviderConfig } from "./provider";
import { ensureStudioRoom, isStudioNotMigrated } from "./provision";
import { lateStartMinutes } from "./attendance";
import {
  claimsFor,
  decideJoin,
  doorsCloseAt,
  GRACE_MINUTES_AFTER,
  type JoinRefusal,
  type StudioRole,
  TOKEN_TTL_SECONDS,
} from "./tokens";

/**
 * The server path from "somebody pressed Join" to "a token they can connect with".
 *
 * Everything this function does was already decided somewhere testable:
 * `decideJoin` decides whether they may enter, `claimsFor` decides what the
 * token says, and `provider.issueToken` turns that into a vendor JWT. This
 * module is the wiring, plus the two side effects that only make sense here —
 * opening the provider room, and recording that a person arrived.
 *
 * ## Refusals are uniform on purpose
 *
 * Every refusal returns the same shape with a sentence for the person and a
 * machine-readable `reason`. None of them says whether the room exists.
 * `decideJoin` checks identity before time precisely so that probing a room id
 * teaches a stranger nothing, and that property is lost the moment this
 * function answers "no such room" differently from "not your class".
 *
 * ## It never throws for an expected refusal
 *
 * A refused join is an ordinary outcome — somebody clicked a stale link, or
 * arrived an hour early. Those render as a sentence on a page. Only a genuine
 * fault (the provider is down, the database is unreachable) throws.
 */

export type JoinResult =
  | {
      ok: true;
      token: string;
      url: string;
      roomId: string;
      providerRoomId: string;
      role: StudioRole;
      canPublish: boolean;
      canModerate: boolean;
      /** Seconds. The client reconnects with a fresh token before this lapses. */
      expiresIn: number;
      /** The class's own times, for the lesson clock. Epoch ms. */
      startsAt: number;
      endsAt: number;
    }
  | {
      ok: false;
      reason: JoinRefusal | "no-provider" | "provider-error" | "not-migrated";
      message: string;
      /**
       * Set for `waiting-for-admission` and for NOTHING else.
       *
       * The waiting room is not a dead end: the student has to knock, so the
       * tutor sees them, and then poll until they are let in. Both calls need
       * the room id, and the page cannot look it up — doing so would be a
       * second, unguarded path to the same row.
       *
       * It is safe for exactly this one refusal and unsafe for the others.
       * This person has already passed the identity check: they hold a
       * `StudioParticipant` row for this class, so the id tells them nothing
       * they do not have. Every other refusal keeps it ABSENT on purpose —
       * `not-a-participant`, `unknown-role` and an unknown session all return
       * the same shape and the same sentence, because any difference between
       * them turns this route into an oracle a stranger can probe a session id
       * against. `join.test.ts` asserts that.
       */
      roomId?: string;
    };

/**
 * What each refusal says to the person who hit it.
 *
 * Written for a parent on a phone, not for an engineer. Three of them are
 * deliberately vague about the room — `not-a-participant`, `unknown-role` and
 * an unknown room all say the same thing, because the alternative is a
 * disclosure oracle.
 */
const REFUSAL_COPY: Record<
  JoinRefusal | "no-provider" | "provider-error" | "not-migrated",
  string
> = {
  "not-a-participant":
    "This class is not on your timetable. If you think that is wrong, message us from your dashboard and we will check.",
  /**
   * NOT an error, and it must not read like one.
   *
   * This is the ordinary first thirty seconds of every student's lesson: they
   * arrived, the tutor has not pressed admit yet. The copy says what is
   * happening and what happens next, and deliberately does not suggest they
   * have done anything wrong or should try again — the page waits for them.
   */
  "waiting-for-admission":
    "You are in the waiting room. Your tutor can see that you are here and will let you in — keep this page open.",
  /**
   * Reworded with the refusal itself: `decideJoin` now refuses only a REMOVED
   * participant here, never one who merely left, so "you have left this class"
   * described the wrong person. Leaving and coming back is ordinary.
   */
  "left-the-room":
    "You were removed from this class. If you think that is a mistake, message us from your dashboard.",
  "unknown-role":
    "This class is not on your timetable. If you think that is wrong, message us from your dashboard and we will check.",
  "room-ended": "This class has ended.",
  "too-early":
    "The classroom opens ten minutes before the lesson starts. Come back then — you do not need a new link.",
  "too-late":
    "The classroom has closed for this lesson. If you need to reschedule, you can do that from your dashboard.",
  "no-provider":
    "The classroom is not available right now. Nothing is wrong with your booking — we have been told and are on it.",
  "provider-error":
    "The classroom could not be opened. Nothing is wrong with your booking — try again in a moment.",
  /**
   * The Phase 11 migration has not been applied on this database.
   *
   * Worded for the person in front of it, not for whoever has to fix it: a
   * student whose lesson starts in two minutes cannot act on "run the
   * migration", and telling them the schema is incomplete would be alarming
   * and useless. `/admin/studio` is where the real diagnosis belongs.
   */
  "not-migrated":
    "The classroom is not available yet. Nothing is wrong with your booking — we have been told and are on it.",
};

function refuse(
  reason: JoinRefusal | "no-provider" | "provider-error" | "not-migrated",
  roomId?: string,
): JoinResult {
  // `roomId` is threaded through rather than spread in, so a future refusal
  // cannot pick it up by accident: a caller has to pass it deliberately, and
  // only one does.
  return roomId
    ? { ok: false, reason, message: REFUSAL_COPY[reason], roomId }
    : { ok: false, reason, message: REFUSAL_COPY[reason] };
}

/**
 * Admit a user to a class, or say why not.
 *
 * `userId` comes from the session at the call site and is never a parameter the
 * browser supplies — a server action's arguments are whatever the caller sent,
 * so a `userId` passed in from the client would be a claim, not a fact.
 */
/**
 * The name the others in the room see on this person's tile.
 *
 * Carried in the TOKEN, set here on the server. The client's own `setName`
 * needs a grant we deliberately do not give — it would let anybody rename
 * themselves "Tutor" — so before this every tile showed the raw user id.
 *
 * Never the id as a fallback: a lookup that fails names the role instead, and
 * the join goes ahead regardless — a missing name is not a reason to keep a
 * child out of their lesson.
 */
export async function participantDisplayName(userId: string, role: string): Promise<string> {
  let user: { firstName: string | null; lastName: string | null } | null = null;
  try {
    user = await prisma.user.findUnique({ where: { id: userId }, select: { firstName: true, lastName: true } });
  } catch {
    user = null;
  }
  const name = [user?.firstName, user?.lastName]
    .map((part) => (part ?? "").trim())
    .filter(Boolean)
    .join(" ");
  if (name) return name.slice(0, 80);
  return role ? role.charAt(0).toUpperCase() + role.slice(1) : "Guest";
}

/** The class's room, its window and status, and everybody seated in it. */
function readRoom(sessionId: string) {
  return prisma.studioRoom.findUnique({
    where: { sessionId },
    select: {
      id: true,
      status: true,
      providerRoomId: true,
      session: { select: { scheduledAt: true, durationMinutes: true, status: true } },
      participants: {
        select: { userId: true, role: true, invisible: true, leftAt: true, removed: true },
      },
    },
  });
}

export async function joinStudio(sessionId: string, userId: string, now = new Date()): Promise<JoinResult> {
  // The first join after a restart must sign with the hub's key, not a stale .env one.
  // Awaited before `providerStatus()`, so the address returned below and the key
  // `getProvider()` signs with come from the same read of the hub.
  await ensureProviderConfig();
  const status = providerStatus();
  if (!status.configured) return refuse("no-provider");

  /**
   * Read first; provision only when the room, or this person's seat in it,
   * is missing.
   *
   * The room is created on first arrival, by whoever arrives first (or at
   * booking). This runs for anybody who hits the URL, including a stranger,
   * which is safe precisely because provisioning grants nothing: it writes
   * rows for the class's own tutor and student and nobody else, and
   * `decideJoin` below is what reads them. A stranger provisions a room they
   * are then refused from, and gets the same sentence as if it had never
   * existed. Everybody else skips it: provisioning on every render and every
   * reconnect was a session read and two writes to learn what this read says.
   */
  let room;
  try {
    room = await readRoom(sessionId);
    if (!room || !room.participants.some((seat) => seat.userId === userId)) {
      const provisioned = await ensureStudioRoom(sessionId);
      // Every refusal stops here, not only the unmigrated one — same sentence
      // as a stranger gets, so it is not an oracle.
      if (!provisioned.ok) return refuse("notMigrated" in provisioned ? "not-migrated" : "not-a-participant");
      room = await readRoom(sessionId);
    }
  } catch (error) {
    // The same guard as provisioning: without it, a database that has not had
    // the Phase 11 migration applied answers every classroom URL with a 500.
    if (isStudioNotMigrated(error)) return refuse("not-migrated");
    throw error;
  }

  // Same answer as "you are not in this class" — see the note above.
  if (!room) return refuse("not-a-participant");

  /**
   * A cancelled or moved class keeps the room it was provisioned at booking,
   * and that room says nothing about the session — so without this a cancelled
   * lesson opened, at its old time, to anybody seated in it. `ensureStudioRoom`
   * refuses these too, for a room it has not made yet.
   */
  if (room.session.status === "cancelled" || room.session.status === "rescheduled") {
    return refuse("not-a-participant");
  }

  /**
   * Has the tutor let this person in?
   *
   * The same answer every in-room action gets (`admittedTo`), so the token and
   * the side channels cannot disagree. A tutor, staff or an invisible observer
   * is never queued, and costs no query.
   *
   * A failure here is a REFUSAL, not an assumption. If the events cannot be
   * read we do not know whether anybody opened the door, and the safe answer
   * in a room with a child in it is to keep it shut.
   */
  const me = room.participants.find((p) => p.userId === userId) ?? null;
  let admitted = false;
  if (me) {
    try {
      // A parent who is no longer the child's parent is a stranger to this
      // class, not somebody waiting at its door.
      if (me.role === "parent" && !(await parentMayStay(room.id, userId))) return refuse("not-a-participant");
      admitted = await admittedTo(room.id, me);
    } catch (error) {
      if (isStudioNotMigrated(error)) return refuse("not-migrated");
      throw error;
    }
  }

  const decision = decideJoin(
    {
      id: room.id,
      status: room.status,
      scheduledAt: room.session.scheduledAt,
      durationMinutes: room.session.durationMinutes,
    },
    room.participants.map((p) => (p.userId === userId ? { ...p, admitted } : p)),
    userId,
    now,
  );

  if (!decision.ok) {
    /**
     * The one refusal that is a WAITING ROOM rather than a closed door.
     *
     * Everything else here is final — wrong class, too late, ended, removed.
     * This one resolves by itself in about fifteen seconds, as soon as the
     * tutor presses a key, so the page it leads to has to be able to knock
     * and to notice. Without the room id it would be a static sentence
     * telling a thirteen-year-old to wait, with nothing on the other side
     * ever learning they were there.
     */
    return decision.reason === "waiting-for-admission"
      ? refuse(decision.reason, room.id)
      : refuse(decision.reason);
  }
  const { grant } = decision;

  try {
    const provider = getProvider();

    /**
     * The provider room is made by the first connect, from the settings the
     * token carries (`issueToken`), with no call to LiveKit's server API here.
     *
     * That API allows a project 1,000 requests a minute. Asking it for the
     * room on every arrival was about a hundred a second at the top of the
     * hour, and asking on each class's first join was still one call per
     * class, so ten thousand classes starting at five o'clock would be refused
     * for ten minutes. The name is a function of the room id, the same one the
     * token is for, so it is recorded without asking.
     */
    const providerRoomId = room.providerRoomId ?? providerRoomName(room.id);
    const token = await provider.issueToken(
      grant,
      claimsFor(grant, now),
      await participantDisplayName(userId, grant.role),
    );

    /**
     * The room's own lifecycle, and the arrival, in one transaction.
     *
     * Both or neither: a participant row saying somebody joined a room whose
     * status is still `scheduled` is the state the admin wall cannot explain,
     * and it is what you get if these are two awaits with a failure between
     * them. A batch rather than an interactive transaction: nothing here waits
     * on the answer to anything else, and an interactive one holds a pooled
     * connection across round trips and is the first thing to time out when
     * the pool is busy — at the top of the hour, when everybody joins.
     */
    await prisma.$transaction([
      // Only when there is something to change: a rejoin into a live room
      // has nothing to say about the room.
      ...(room.status !== "live" || room.providerRoomId !== providerRoomId
        ? [
            prisma.studioRoom.update({
              where: { id: room.id },
              data: {
                providerRoomId,
                /**
                 * `live` the moment anybody is actually in it, and `startedAt`
                 * only once. A tutor who joins, drops and rejoins must not
                 * reset the start time — `attendance.ts` reads it, and a moved
                 * start time turns a 60-minute lesson into a 5-minute one in
                 * the record.
                 */
                status: "live",
                ...(room.status === "scheduled" ? { openedAt: now } : {}),
                ...(room.status !== "live" ? { startedAt: now } : {}),
              },
            }),
          ]
        : []),

      /**
       * First arrival stamps `joinedAt`; every later one increments `rejoinCount`.
       *
       * Two conditional `updateMany` calls rather than one `update`, because
       * the two cases need different writes and the condition is a column
       * value. `updateMany`'s `where` is the compare-and-swap, and the ORDER
       * is what makes exactly one of them write: the rejoin runs first, so it
       * cannot see the `joinedAt` the first-arrival update is about to set.
       *
       * Never a second row. A flaky connection that reconnects four times is
       * ONE attendance with evidence of four drops — the distinction
       * `attendance.ts` exists to preserve — and a second row would read as a
       * second person in the lesson.
       */
      prisma.studioParticipant.updateMany({
        where: { roomId: room.id, userId, joinedAt: { not: null } },
        /**
         * Back in the room, so no longer "left". Without clearing it a
         * student who dropped and came back stayed marked gone for the rest
         * of the lesson — and since leaving only stamps a seat whose
         * `leftAt` is null, their real final departure was never recorded.
         */
        data: { rejoinCount: { increment: 1 }, leftAt: null },
      }),
      prisma.studioParticipant.updateMany({
        where: { roomId: room.id, userId, joinedAt: null },
        data: { joinedAt: now },
      }),

      prisma.studioEvent.create({
        data: {
          roomId: room.id,
          actorUserId: userId,
          kind: "join",
          /**
           * The event stream is what replaces recording (§5.7.8), so a join
           * records what was granted, not just that it happened. "Who could
           * see this lesson, and could they speak?" has to be answerable later
           * without the token, which is gone in five minutes.
           */
          payload: {
            role: grant.role,
            invisible: grant.invisible,
            canPublish: grant.canPublish,
            canModerate: grant.canModerate,
          },
        },
      }),
    ]);

    /**
     * The class's actual start, from the tutor's first arrival.
     *
     * `lateStartMinutes: null` in the `where` is the compare-and-swap: only the
     * first visible tutor join writes it, so a drop-and-rejoin twenty minutes
     * in cannot rewrite an on-time start as a late one. Outside the
     * transaction and allowed to fail — before the phase14 migration the
     * column does not exist (P2022), and a join must never die on telemetry.
     */
    if (grant.role === "tutor" && !grant.invisible) {
      await prisma.teachingSession
        .updateMany({
          where: { id: sessionId, lateStartMinutes: null },
          data: { lateStartMinutes: lateStartMinutes(room.session.scheduledAt, now) },
        })
        .catch(() => undefined);
      /**
       * And the class's own start time, the same way: first visible tutor
       * join only. It stayed null for every Studio class, so the session page
       * and the operations views had no actual start to show.
       */
      await prisma.teachingSession.updateMany({
        where: { id: sessionId, startedAt: null },
        data: { startedAt: now },
      });
    }

    /**
     * An invisible observer's presence is logged where reads are logged.
     *
     * Same obligation as reading somebody's conversation: invisible to the
     * room, never invisible to the audit. Written outside the transaction and
     * allowed to fail silently — telemetry must not abort a join — but it is
     * written for every observed room.
     */
    if (grant.invisible) {
      await prisma.accessLog
        .create({
          data: {
            userId,
            kind: "thread.read",
            outcome: "ok",
            meta: { surface: "studio", roomId: room.id, sessionId },
          },
        })
        .catch(() => undefined);
    }

    return {
      ok: true,
      token,
      url: status.url,
      roomId: room.id,
      providerRoomId,
      role: grant.role,
      canPublish: grant.canPublish,
      canModerate: grant.canModerate,
      expiresIn: TOKEN_TTL_SECONDS,
      startsAt: room.session.scheduledAt.getTime(),
      endsAt: room.session.scheduledAt.getTime() + room.session.durationMinutes * 60_000,
    };
  } catch (error) {
    if (error instanceof ProviderUnavailable) return refuse("no-provider");
    // A database failure is a real fault and must not be dressed up as a
    // polite refusal — the caller's error boundary should see it.
    throw error;
  }
}

/**
 * Record that somebody left, and end the room if the tutor was the last out.
 *
 * Separate from the provider's own disconnect handling on purpose: LiveKit
 * knows the socket closed, but only we know whether that means "the lesson is
 * over" or "their train went into a tunnel". The row this writes is what
 * `attendance.ts` reads.
 */
export async function leaveStudio(roomId: string, userId: string, now = new Date()): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.studioParticipant.updateMany({
      where: { roomId, userId, leftAt: null },
      data: { leftAt: now },
    });
    await tx.studioEvent.create({
      data: { roomId, actorUserId: userId, kind: "leave", payload: {} },
    });
  });
}

/**
 * End the class for everybody.
 *
 * Only a moderator reaches this — the caller checks `canModerate`. Ending is
 * deliberately irreversible: `decideJoin` refuses `room-ended` before it
 * checks the clock, so a tutor who ends a class has genuinely closed it rather
 * than hidden it until the grace period lapses.
 */
export async function endStudio(roomId: string, actorUserId: string | null, now = new Date()): Promise<void> {
  const room = await prisma.studioRoom.findUnique({
    where: { id: roomId },
    select: { providerRoomId: true, status: true },
  });
  // Already over: a second End must not move `endedAt`, log another end, or
  // call LiveKit again.
  if (room?.status === "ended") return;

  if (room?.providerRoomId) {
    // Best effort, and before the write: if LiveKit is unreachable the room
    // still has to be marked ended in our record, or a class nobody can leave
    // stays "live" on the admin wall for ever.
    await getProvider()
      .endRoom(room.providerRoomId)
      .catch(() => undefined);
  }
  // A group still in a breakout would otherwise go on talking after End.
  await endBreakoutRooms(roomId);

  await prisma.$transaction(async (tx) => {
    const ended = await tx.studioRoom.update({
      where: { id: roomId },
      data: { status: "ended", endedAt: now },
      select: { sessionId: true },
    });
    // The class's end, once: an end that already happened is not moved.
    await tx.teachingSession.updateMany({
      where: { id: ended.sessionId, endedAt: null },
      data: { endedAt: now },
    });
    await tx.studioParticipant.updateMany({
      where: { roomId, leftAt: null },
      data: { leftAt: now },
    });
    await tx.studioEvent.create({
      data: { roomId, actorUserId, kind: "moderation.end", payload: {} },
    });
  });
}

/** How many overdue rooms the sweep reads at a time. */
const SWEEP_BATCH = 50;
/** How many it ends at once: each takes a connection, and a process may have only three to serve everybody. */
const SWEEP_AT_ONCE = 2;
/** How long one sweep may run. The tick has other jobs waiting behind this one. */
const SWEEP_BUDGET_MS = 25_000;

/**
 * End every room still open after its window has closed.
 *
 * `decideJoin` checks the window only when a token is minted. Once connected,
 * the SFU refreshes everybody's token over the signal socket, so nothing ever
 * closed a class whose people simply did not leave — and an overrunning class
 * is exactly the one ops cannot watch, because `addStudioObserver` refuses a
 * seat after `doorsCloseAt`. The automation tick calls this, so an overrun is
 * bounded by the tick's interval. Ended by nobody (`actorUserId` null): the
 * clock did it.
 *
 * The database looks for the overdue rooms, by the same sum as `doorsCloseAt`:
 * picked out here from a list of the oldest open rooms, a page of long lessons
 * still running would hide every overdue one behind it. Raw SQL because Prisma
 * cannot compare a sum of two columns. `scheduledAt` is UTC with no zone on it,
 * so the bound is made the same; left as it comes, Postgres may compare the
 * two in the connection's own time zone and find a running class overdue.
 *
 * A room that cannot be ended does not stop the others. It is logged, left for
 * the next tick, and reported as the job's failure once the rest are done, so
 * the platform page shows it.
 *
 * ponytail: a backlog too long for `SWEEP_BUDGET_MS` drains over a few ticks.
 *
 * The LiveKit webhook (`/api/webhooks/livekit`) stamps exact `leftAt` and
 * ends rooms the provider finished; this sweep is the backstop for a room the
 * webhook never heard about, and only holds while a cron calls
 * `/api/automation/tick`.
 */
export async function endOverdueStudioRooms(now = new Date()): Promise<number> {
  const stopAt = Date.now() + SWEEP_BUDGET_MS;
  const closedBefore = new Date(now.getTime() - GRACE_MINUTES_AFTER * 60_000);
  let ended = 0;
  let failed = 0;
  // The last room read. Passing it, ended or not, is what keeps a room that
  // cannot be ended from being tried again and again in one sweep.
  let after = "";

  while (Date.now() < stopAt) {
    const rooms = await prisma.$queryRaw<Array<{ id: string; scheduledAt: Date; durationMinutes: number }>>`
      SELECT r."id", s."scheduledAt", s."durationMinutes"
      FROM "StudioRoom" r
      JOIN "TeachingSession" s ON s."id" = r."sessionId"
      WHERE r."status" IN ('open', 'live')
        AND s."scheduledAt" + GREATEST(s."durationMinutes", 0) * interval '1 minute'
            < (${closedBefore}::timestamptz AT TIME ZONE 'UTC')
        AND r."id" > ${after}
      ORDER BY r."id"
      LIMIT ${SWEEP_BATCH}`;
    if (rooms.length === 0) break;
    after = rooms[rooms.length - 1].id;
    // An end cannot be undone, so the door's own rule has the last word.
    const overdue = rooms.filter((room) => now > doorsCloseAt(room));

    for (let i = 0; i < overdue.length && Date.now() < stopAt; i += SWEEP_AT_ONCE) {
      const few = overdue.slice(i, i + SWEEP_AT_ONCE);
      const results = await Promise.allSettled(few.map((room) => endStudio(room.id, null, now)));
      results.forEach((result, index) => {
        if (result.status === "fulfilled") {
          ended += 1;
          return;
        }
        failed += 1;
        console.error("[studio] could not end the overdue room", few[index].id, result.reason);
      });
    }
  }

  if (failed > 0) throw new Error(`${failed} overdue room(s) could not be ended; ${ended} were.`);
  return ended;
}
