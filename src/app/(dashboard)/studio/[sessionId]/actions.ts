"use server";

import { prisma } from "@/lib/db";
import { isMissingColumnError } from "@/lib/db-errors";
import { SNAPSHOT_INTERVAL_MS } from "@/lib/studio/board";
import { mayPinDoubt, type SignalRow } from "@/lib/studio/channel";
import { endStudio, leaveStudio } from "@/lib/studio/join";
import { networkReportSchema } from "@/lib/studio/network-stats";
import { isStudioNotMigrated } from "@/lib/studio/provision";
import { liveRoom, participantOf } from "@/lib/studio/seat";
import { doorsCloseAt } from "@/lib/studio/tokens";

/**
 * The classroom's three writes.
 *
 * ## Every one of these re-checks who is calling
 *
 * A `"use server"` module is a public POST endpoint. Its arguments are
 * whatever the caller sent, so `roomId` is a claim and nothing more — anybody
 * can POST this with any room id they can guess. None of these functions takes
 * a `userId`, because a user id from the client is not evidence of anything;
 * it is read from the session every time.
 *
 * The rule that follows: a caller may only affect a room they are a
 * participant of, which is a database lookup on every call. It costs one
 * indexed read per action, and the actions run a handful of times per lesson.
 *
 * ## Refusals are silent
 *
 * These return `void`. A caller probing room ids learns nothing from the
 * response, and the legitimate client has nothing useful to do with a failure
 * anyway — the person has already left the page.
 */

export async function leaveStudioAction({ roomId }: { roomId: string }): Promise<void> {
  const participant = await participantOf(roomId);
  if (!participant) return;
  await leaveStudio(roomId, participant.userId);
}

/**
 * End the class for everybody.
 *
 * Only the tutor. **Not staff** — the same rule `decideJoin` applies when it
 * decides `canModerate`, and it is restated here rather than inferred because
 * this is a separate entry point. An observer who could end a lesson would be
 * an invisible presence able to act on the room, which is a much larger power
 * than watching it; an ops member who genuinely needs to intervene joins
 * visibly, which is a deliberate and logged act.
 */
export async function endStudioAction({ roomId }: { roomId: string }): Promise<void> {
  const participant = await participantOf(roomId);
  if (!participant || participant.role !== "tutor" || participant.invisible) return;
  await endStudio(roomId, participant.userId);
}

/**
 * Record how the connection felt, as the client measured it.
 *
 * Reported, never scored against a tutor: this measures their ISP, not their
 * teaching. It exists so that "the class was unwatchable" has evidence
 * attached to it afterwards, instead of being one person's word against
 * another's in a refund conversation.
 *
 * `network` is what the browser's own WebRTC stats said at the same moment —
 * a TURN relay or not, and the share of incoming packets lost
 * (`network-stats.ts`) — kept on the seat for the platform-wide figures in
 * `health.ts`. Validated, and written separately so the grade is kept on a
 * database that does not have those columns yet (phase15/110).
 */
export async function reportGradeAction({
  roomId,
  grade,
  network,
}: {
  roomId: string;
  grade: string;
  network?: unknown;
}): Promise<void> {
  // Allow-listed rather than written through: this string reaches a column,
  // and the three words are what every reader of it expects to find.
  if (grade !== "good" && grade !== "fair" && grade !== "poor") return;

  const participant = await participantOf(roomId);
  if (!participant) return;

  const where = { roomId, userId: participant.userId };
  await prisma.studioParticipant.updateMany({ where, data: { connectionGrade: grade } });

  const parsed = networkReportSchema.safeParse(network);
  if (!parsed.success) return;
  const { relayed, packetLossPercent } = parsed.data;
  if (relayed === null && packetLossPercent === null) return;
  try {
    await prisma.studioParticipant.updateMany({
      where,
      data: {
        ...(relayed !== null ? { relayed } : {}),
        ...(packetLossPercent !== null ? { packetLossPercent } : {}),
      },
    });
  } catch (error) {
    if (!isMissingColumnError(error)) throw error;
  }
}

/**
 * Persist what the board looks like now.
 *
 * The board is not recorded — §5.7.8 — so this is a periodic still, at most
 * every thirty seconds and only when the board changed, not a stroke-by-stroke
 * history. It is the evidence that a lesson happened and what was taught,
 * which is what the event stream puts in place of a recording.
 *
 * Written by the tutor only — the one seat that draws. An observer's token
 * forbids publishing, and the role check below refuses every other seat.
 */
export async function snapshotBoardAction({
  roomId,
  elements,
}: {
  roomId: string;
  elements: unknown[];
}): Promise<void> {
  const participant = await participantOf(roomId);
  // Only the visible tutor draws (`canDraw` in Classroom.tsx), so only the
  // tutor's still is evidence. A student or parent seat posting crafted
  // elements would otherwise become the class record, the picture on a doubt
  // in homework, and the board a tutor gets back when theirs comes back empty.
  if (!participant || participant.invisible || participant.role !== "tutor") return;

  /**
   * A ceiling, because this is a public endpoint taking an array.
   *
   * Without it a crafted call writes an arbitrarily large JSON blob into the
   * database on every POST. 5,000 elements is far more than an hour of
   * teaching produces and far less than a problem.
   */
  if (!Array.isArray(elements) || elements.length > 5_000) return;

  /**
   * Inside the class, and at the board's own pace.
   *
   * Each row can be about a megabyte of JSONB, and a seat used to be all it
   * took to write one on every POST, for ever. The record is of the lesson, so
   * nothing is written once the room has ended or its window has closed, and
   * the client snapshots every 30 s — half that is the most one person needs.
   */
  const room = await liveRoom(roomId);
  const now = new Date();
  if (!room || now.getTime() > doorsCloseAt(room.session).getTime()) return;

  const latest = await prisma.studioEvent.findFirst({
    where: { roomId, kind: "board.snapshot" },
    orderBy: { at: "desc" },
    select: { id: true, at: true, actorUserId: true },
  });
  if (
    latest &&
    latest.actorUserId === participant.userId &&
    now.getTime() - latest.at.getTime() < SNAPSHOT_INTERVAL_MS / 2
  ) {
    return;
  }

  const payload = { count: elements.length, elements } as never;

  /**
   * One row per stretch of the lesson, not one per thirty seconds.
   *
   * Every row is the whole board, so appending one per save made a lesson's
   * storage grow with the square of its length. The record only ever reads two
   * kinds of still: the last one before each `page.add` (`class-record.ts`) and
   * the last one at or before each `doubt.pin` (`doubts.ts`) — plus the very
   * last. So the newest still is overwritten in place while nothing since it
   * could have picked it, and a new row starts only once a page was added or a
   * doubt pinned after it. Readers see exactly the stills they saw before.
   */
  // Only one's own still is overwritten: a student saving after the tutor must not replace the tutor's.
  if (latest && latest.actorUserId === participant.userId) {
    const picked = await prisma.studioEvent.findFirst({
      where: { roomId, kind: { in: ["page.add", "doubt.pin"] }, at: { gte: latest.at } },
      select: { id: true },
    });
    if (!picked) {
      await prisma.studioEvent.update({
        where: { id: latest.id },
        data: { payload, at: now, actorUserId: participant.userId },
      });
      return;
    }
  }

  await prisma.studioEvent.create({
    data: { roomId, actorUserId: participant.userId, kind: "board.snapshot", payload },
  });
}

/**
 * The newest saved still's elements, for a tutor whose board came back empty
 * with nobody in the room holding it. An erase deletes the stills, so an erased
 * board cannot come back this way.
 */
export async function latestBoardAction({ roomId }: { roomId: string }): Promise<unknown[]> {
  const participant = await participantOf(roomId);
  if (!participant || participant.role !== "tutor" || participant.invisible) return [];
  const latest = await prisma.studioEvent.findFirst({
    where: { roomId, kind: "board.snapshot" },
    orderBy: { at: "desc" },
    select: { payload: true },
  });
  const elements = (latest?.payload as { elements?: unknown } | null | undefined)?.elements;
  return Array.isArray(elements) ? elements : [];
}

/**
 * Persist one data-channel message to the room's timeline.
 *
 * The chat, the hand raises and the pinned doubts are not decoration: §5.7.8
 * chose not to record, and named these as the substitute. They are what
 * answers "the tutor never showed" or "nothing was covered" when there is no
 * video to look at — append-only and timestamped, kilobytes per class.
 *
 * Persisted server-side rather than trusted from the wire. Every browser in
 * the room receives the same packet, so letting each one write its own copy
 * would multiply every line by the number of participants and let any of them
 * forge another's.
 */
export async function recordChannelAction({
  roomId,
  kind,
  text,
  id,
  target,
}: {
  roomId: string;
  kind: string;
  text?: string;
  /** The id the doubt travelled under on the wire, so a reload does not draw it twice. */
  id?: string;
  /** `hand.clear` only: whose hand the tutor took down. */
  target?: string;
}): Promise<void> {
  // Allow-listed, because this string becomes `StudioEvent.kind` and the
  // timeline is read back by kind. An open column would let a caller write
  // rows that masquerade as a moderation action.
  // Chat is NOT here: it lives in the classroom Thread (`classroom-chat.ts`),
  // where unsend and the thread view can see it. A `chat` event written here
  // would be a second, uneditable record of words nobody sent through chat.
  if (!(SIGNAL_KINDS as readonly string[]).includes(kind)) return;

  const participant = await participantOf(roomId);
  // An observer sends nothing. Their token forbids publishing and the SFU
  // drops it; this is the check at the entry point a UI bug would bypass.
  if (!participant || participant.invisible) return;

  // The student, or the tutor on their behalf — the same rule `maySend`
  // applies on the wire, restated because a server action is a public endpoint.
  if (kind === "doubt.pin" && !mayPinDoubt(participant.role)) return;
  // Only the tutor takes somebody else's hand down (`mayLowerHandOf`).
  const whose = typeof target === "string" ? target.trim().slice(0, 64) : "";
  if (kind === "hand.clear" && (participant.role !== "tutor" || !whose)) return;

  const body = typeof text === "string" ? text.trim().slice(0, 1_000) : "";
  if (kind === "doubt.pin" && !body) return;
  const clientId = kind === "doubt.pin" && typeof id === "string" ? id.slice(0, 64) : "";

  // The lesson's record ends with the lesson.
  if (!(await liveRoom(roomId))) return;

  await prisma.studioEvent.create({
    data: {
      roomId,
      actorUserId: participant.userId,
      kind,
      payload: {
        role: participant.role,
        ...(body ? { text: body } : {}),
        ...(clientId ? { clientId } : {}),
        ...(kind === "hand.clear" ? { target: whose } : {}),
      },
    },
  });
}

/** The kept kinds a reload rebuilds the hands and doubts from. */
const SIGNAL_KINDS = ["hand.raise", "hand.lower", "hand.clear", "doubt.pin"] as const;

/** Newest first, so a long class keeps its latest hands rather than its first. */
const SIGNAL_LIMIT = 500;

/**
 * The room's hands and doubts so far, for a screen that just (re)loaded.
 *
 * Read by anybody seated in the room, the observer included — the same
 * people the data channel already shows them to. Whispers and snapshots are
 * not signal kinds and are never read here.
 */
export async function classroomSignalsAction({ roomId }: { roomId: string }): Promise<SignalRow[]> {
  if (typeof roomId !== "string" || !roomId) return [];
  const participant = await participantOf(roomId);
  if (!participant) return [];

  try {
    const rows = await prisma.studioEvent.findMany({
      where: { roomId, kind: { in: [...SIGNAL_KINDS] } },
      orderBy: { at: "desc" },
      take: SIGNAL_LIMIT,
      select: { id: true, kind: true, actorUserId: true, at: true, payload: true },
    });
    return rows.map((row) => {
      const payload = (row.payload && typeof row.payload === "object" ? row.payload : {}) as Record<string, unknown>;
      const text = (key: string) => (typeof payload[key] === "string" ? (payload[key] as string) : undefined);
      return {
        id: row.id,
        kind: row.kind,
        actorUserId: row.actorUserId,
        at: row.at.getTime(),
        text: text("text"),
        target: text("target"),
        clientId: text("clientId"),
        role: text("role"),
      };
    });
  } catch (error) {
    if (isStudioNotMigrated(error)) return [];
    throw error;
  }
}
