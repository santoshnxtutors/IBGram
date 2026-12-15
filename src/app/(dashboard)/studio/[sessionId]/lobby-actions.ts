"use server";

import { prisma } from "@/lib/db";
import { admittedTo, lastAtTheDoor } from "@/lib/studio/admission";
import { lastPreflights } from "@/lib/studio/preflight-store";
import { isStudioNotMigrated } from "@/lib/studio/provision";
import { participantOf } from "@/lib/studio/seat";
import { doorsCloseAt, needsAdmission } from "@/lib/studio/tokens";
import {
  ADMIT_KIND,
  isAdmitted,
  KNOCK_KIND,
  type LobbyState,
  MAX_LOBBY_RECORDS,
  mayAdmit,
  recordsFromEvents,
  waitingFrom,
} from "@/lib/studio/lobby";

/**
 * The door's three writes and its one read.
 *
 * Same contract as `actions.ts` and for the same reason: a `"use server"`
 * module is a public POST endpoint, its arguments are whatever the caller
 * sent, and `roomId` is a claim. None of these takes the caller's own user id —
 * it is read from the session every time.
 *
 * ## The admit rule is enforced here, not in the UI
 *
 * `Lobby.tsx` hides the queue from a student. That is a courtesy so the UI
 * does not lie. **The rule is `mayAdmit` below**, checked against a row this
 * server read, because a hidden button is not a permission and a student who
 * could POST an admission could let somebody into a paid class.
 *
 * ## Refusals are silent
 *
 * `void` from the writes, and an empty state from the read. A caller probing
 * room ids learns nothing from either, which is the same property
 * `decideJoin` protects by checking identity before the clock.
 */

/**
 * "I am here."
 *
 * Written for everybody who arrives, **including an invisible observer** —
 * they never enter the queue, but §5.4's rule is invisible to the room, never
 * invisible to the audit, so the arrival is on the record either way. The
 * `invisible` flag goes into the payload here, server-side, which is what
 * makes it safe for `waitingFrom` to act on later.
 *
 * **Not for somebody already let in.** The newest record decides `isAdmitted`,
 * and the classroom knocks on every mount — so an admitted student knocked
 * themselves back out of the class: the tutor saw them queued again, and their
 * next reconnect or breakout recall landed them in the waiting room. Nor for
 * somebody already in the queue: they keep the time they first knocked
 * (`waitingFrom`), so another row says nothing and everybody reading the lobby
 * has to read it. True when a knock was recorded, so the caller rings the
 * doorbell only for a real one.
 */
export async function knockLobbyAction({ roomId }: { roomId: string }): Promise<boolean> {
  const participant = await participantOf(roomId, { waiting: true });
  if (!participant) return false;

  try {
    const last = await lastAtTheDoor(roomId, participant.userId);
    // An observer's knock is the exception: it put nobody in the queue, so the
    // next one is a new arrival to record, or their first knock as a visible one.
    if (last && !last.invisible) return false;
    await prisma.studioEvent.create({
      data: {
        roomId,
        actorUserId: participant.userId,
        kind: KNOCK_KIND,
        payload: { role: participant.role, invisible: participant.invisible },
      },
    });
    return true;
  } catch (error) {
    // A knock is not worth a 500 on the classroom page.
    if (isStudioNotMigrated(error)) return false;
    throw error;
  }
}

/** The room's knocks and admits, newest first, at most `MAX_LOBBY_RECORDS`. */
function lobbyRows(roomId: string) {
  return prisma.studioEvent.findMany({
    where: { roomId, kind: { in: [KNOCK_KIND, ADMIT_KIND] } },
    select: { kind: true, actorUserId: true, at: true, payload: true },
    orderBy: { at: "desc" },
    take: MAX_LOBBY_RECORDS,
  });
}

/**
 * Let one person in.
 *
 * `userId` here is a **target**, not the caller's identity — the one case
 * where this file takes a user id, because "admit this person" cannot be
 * expressed without naming them. It is allow-listed against the room's own
 * participant rows before it reaches a column, so the worst a crafted call can
 * do is admit somebody who was already entitled to be in the class.
 *
 * The actor column records who did it. That is the accountability the event
 * stream exists for (§5.7.8), and it is why the admitted person's id lives in
 * the payload rather than in `actorUserId`.
 */
export async function admitLobbyAction({
  roomId,
  userId,
}: {
  roomId: string;
  userId: string;
}): Promise<void> {
  const participant = await participantOf(roomId);
  if (!participant || !mayAdmit(participant)) return;

  if (typeof userId !== "string" || !userId || userId.length > 64) return;

  try {
    /**
     * The target must already be a participant of this room.
     *
     * Without this a tutor's own session could be used to write an admission
     * for an arbitrary string — a row that reads, for ever, as though
     * somebody who was never in the class was let into it.
     */
    const target = await prisma.studioParticipant.findUnique({
      where: { roomId_userId: { roomId, userId } },
      select: { userId: true, invisible: true },
    });
    if (!target || target.invisible) return;

    await prisma.studioEvent.create({
      data: {
        roomId,
        actorUserId: participant.userId,
        kind: ADMIT_KIND,
        payload: { userId: target.userId },
      },
    });
  } catch (error) {
    if (isStudioNotMigrated(error)) return;
    throw error;
  }
}

/**
 * Who is waiting, and am I in yet.
 *
 * The fallback path as well as the authoritative one. A student who arrives
 * before the tutor publishes their knock into a room with nobody in it, so the
 * knock that matters most is the one no browser ever receives — this read is
 * what puts them on the tutor's screen when the tutor finally connects.
 *
 * The queue is returned **only** to somebody who may admit. For everybody else
 * it is an empty list: who else is in a class is not a student's business, and
 * an endpoint that answered it would make the room's roster public to anybody
 * holding a room id.
 *
 * Nor is the queue READ for them. Everybody at the door asks this every few
 * seconds, and all it can tell them is whether they are in and whether the
 * class is still on.
 */
export async function lobbyStateAction({ roomId }: { roomId: string }): Promise<LobbyState> {
  const empty: LobbyState = {
    waiting: [],
    admitted: false,
    startsAt: null,
    canAdmit: false,
    closed: false,
    expecting: false,
  };

  const participant = await participantOf(roomId, { waiting: true });
  if (!participant) return empty;

  const canAdmit = mayAdmit(participant);

  try {
    const [room, admitted, rows, seats] = await Promise.all([
      prisma.studioRoom.findUnique({
        where: { id: roomId },
        select: { status: true, sessionId: true, session: { select: { scheduledAt: true, durationMinutes: true } } },
      }),
      /**
       * A tutor and an observer are never gated.
       *
       * The tutor is the person who does the admitting, and an observer is
       * nobody the room is allowed to know about — there is no one to let
       * either of them in, so "waiting" would be a state they could never leave.
       */
      admittedTo(roomId, participant),
      canAdmit ? lobbyRows(roomId) : Promise.resolve([]),
      // Only the admitter needs to know whether anybody is still to come.
      canAdmit
        ? prisma.studioParticipant.findMany({
            where: { roomId, removed: false, invisible: false },
            select: { userId: true, role: true },
          })
        : Promise.resolve([]),
    ]);

    const startsAt = room?.session?.scheduledAt?.toISOString() ?? null;
    /**
     * Over, for the door: ended, or past the window `decideJoin` lets anybody
     * in during. A waiting page that kept polling after that waited for ever.
     */
    const closed = !room || room.status === "ended" || Date.now() > doorsCloseAt(room.session).getTime();

    if (!canAdmit) return { waiting: [], admitted, startsAt, canAdmit, closed, expecting: false };

    const records = recordsFromEvents(rows);
    const waiting = waitingFrom(records);
    const expecting =
      !closed && seats.some((seat) => needsAdmission(seat) && !isAdmitted(records, seat.userId));

    /**
     * Names are joined on here rather than carried on the wire.
     *
     * A name in a data-channel payload is a claim like any other, and a queue
     * a student can write the labels for is a queue a student can use to
     * impersonate somebody worth admitting.
     */
    const people =
      waiting.length === 0
        ? []
        : await prisma.user.findMany({
            where: { id: { in: waiting.map((w) => w.userId) } },
            select: { id: true, firstName: true, lastName: true },
          });
    const names = new Map(
      people.map((p) => [p.id, [p.firstName, p.lastName].filter(Boolean).join(" ") || "Guest"]),
    );
    // A parent who asked to sit in (parent-seat.ts) is said to be one, so the
    // tutor knows who they are letting in.
    const parents = new Set(seats.filter((seat) => seat.role === "parent").map((seat) => seat.userId));

    const checks = await lastPreflights(
      waiting.map((w) => w.userId),
      room?.sessionId ?? null,
    );

    return {
      waiting: waiting.map((w) => ({
        ...w,
        name: `${names.get(w.userId) ?? "Guest"}${parents.has(w.userId) ? " (parent)" : ""}`,
        preflight: checks.get(w.userId) ?? null,
      })),
      admitted,
      startsAt,
      canAdmit,
      closed,
      expecting,
    };
  } catch (error) {
    // This read runs on every classroom render. A gate that throws on an
    // unmigrated database 500s the page it was meant to protect.
    if (isStudioNotMigrated(error)) return { ...empty, admitted: true };
    throw error;
  }
}

