"use server";

import { prisma } from "@/lib/db";
import {
  ensureProviderConfig,
  getProvider,
  ProviderUnavailable,
  providerRoomName,
  providerStatus,
} from "@/lib/studio/provider";
import { participantDisplayName } from "@/lib/studio/join";
import { isStudioNotMigrated } from "@/lib/studio/provision";
import { admittedTo } from "@/lib/studio/admission";
import { liveRoom, participantOf } from "@/lib/studio/seat";
import { claimsFor, isStudioRole, type JoinGrant, TOKEN_TTL_SECONDS } from "@/lib/studio/tokens";
import {
  BREAKOUT_EVENT_LIMIT,
  BREAKOUT_KINDS,
  BREAKOUTS_CLOSED,
  type BreakoutView,
  breakoutEndsAt,
  breakoutRoomId,
  canOfferBreakouts,
  clampGroups,
  clampMinutes,
  foldBreakouts,
  planAssignments,
  viewFor,
} from "@/lib/studio/breakout";
import { type Entitlement, freeEntitlement, hasFeature } from "@/lib/tutor/subscription";
import {
  WHISPER_KIND,
  WHISPER_PAGE_LIMIT,
  type WhisperLine,
  type WhisperOutcome,
  mayWhisper,
  normaliseWhisper,
  whisperLineFrom,
  whisperPayload,
} from "@/lib/studio/whisper";
import { routeWhisper } from "@/lib/studio/whisper-alert";

import { loadEntitlement } from "../../tutor/_lib/subscription-data";
import { tutorScope } from "../../tutor/_lib/t3-data";

/**
 * The two features that must not travel over the room's data channel.
 *
 * ## Whisper: a server action IS the privacy
 *
 * Every browser in a LiveKit room receives every data packet — the SFU
 * broadcasts, and a client-side filter is a filter on bytes already sitting on
 * the student's machine. So a whisper is not a message with a flag on it; it
 * is a write to a table, over a channel the student's browser is not party to.
 * The round trip is the feature.
 *
 * Nothing in this file publishes to a room. The whisper path touches
 * `prisma.studioEvent` and `prisma.accessLog` and nothing else.
 *
 * ## Breakouts: the tutor moves people, people do not move themselves
 *
 * Opening, assigning and recalling are all tutor-only, checked here against a
 * `StudioParticipant` row rather than against anything the caller said. A
 * student's only breakout action is `joinBreakoutAction`, which gives them a
 * token for the group they were *already* assigned to and refuses otherwise —
 * there is no argument by which they can name a different group.
 *
 * ## The house rules, restated because this is a public POST endpoint
 *
 * `roomId` is a claim. None of these takes a `userId`. Refusals return `void`
 * or an empty value, so a caller probing room ids learns nothing from the
 * difference between "not your room" and "no such room". Every string that
 * reaches a column is allow-listed and every number clamped.
 */

/* ------------------------------------------------------------------ whisper */

/**
 * Say something only operations will see.
 *
 * Persisted as `StudioEvent` kind `whisper`, which is append-only and
 * timestamped — §5.7.8 made this stream the substitute for a recording, and a
 * private channel with no durable record is a backchannel rather than a
 * feature. Nothing in this module updates or deletes one.
 */
export async function sendWhisperAction({
  roomId,
  text,
}: {
  roomId: string;
  text: string;
}): Promise<WhisperOutcome> {
  const body = normaliseWhisper(text);
  if (!body) return "not-sent";

  const participant = await participantOf(roomId);
  // The family is who this is private FROM, so a student or parent calling
  // this writes nothing — including a student who found the endpoint.
  if (!participant || !mayWhisper(participant.role)) return "not-sent";

  try {
    await prisma.studioEvent.create({
      data: {
        roomId,
        actorUserId: participant.userId,
        kind: WHISPER_KIND,
        // The body lives under `body`, not `text`: see `WHISPER_BODY_KEY`.
        payload: whisperPayload(body, participant.role),
      },
    });
  } catch (error) {
    // A classroom whose database has not had the Studio migration applied must
    // not 500 on a keystroke. Nothing is written and nothing is claimed.
    if (isStudioNotMigrated(error)) return "not-sent";
    throw error;
  }

  // The team's reply needs no alarm; the tutor's request does, when nobody
  // from the team is in the room to read it (`whisper-alert.ts`).
  return participant.role === "tutor" ? routeWhisper(roomId) : "sent";
}

/**
 * Read the private channel back.
 *
 * Returns `[]` for anybody who may not read it — the same answer an unknown
 * room gives, because the alternative tells a prober which room ids are real.
 *
 * A **staff** read writes an `AccessLog` row, exactly as an invisible observer
 * joining does in `join.ts`: staff reading a conversation they are not a
 * visible part of is a read somebody must be able to audit. A tutor reading
 * their own channel is not that, and logging it would bury the rows that
 * matter under every panel open.
 */
export async function readWhispersAction({ roomId }: { roomId: string }): Promise<WhisperLine[]> {
  const participant = await participantOf(roomId);
  if (!participant || !mayWhisper(participant.role)) return [];

  let events;
  try {
    // Newest first with a ceiling, then reversed below: past the ceiling it is
    // the old lines that drop off, not the answer the tutor is waiting for.
    events = await prisma.studioEvent.findMany({
      where: { roomId, kind: WHISPER_KIND },
      orderBy: { at: "desc" },
      select: { id: true, kind: true, payload: true, at: true },
      take: WHISPER_PAGE_LIMIT,
    });
  } catch (error) {
    if (isStudioNotMigrated(error)) return [];
    throw error;
  }

  if (participant.role === "staff") {
    await prisma.accessLog
      .create({
        data: {
          userId: participant.userId,
          kind: "thread.read",
          outcome: "ok",
          meta: { surface: "studio.whisper", roomId },
        },
      })
      // Telemetry must not take down the panel somebody is mid-conversation in.
      .catch(() => undefined);
  }

  return [...events]
    .reverse()
    .map((event) => whisperLineFrom(event))
    .filter((line): line is WhisperLine => line !== null);
}

/* ----------------------------------------------------------------- breakouts */

/** Only a visible tutor opens, assigns or recalls. Staff observe; they do not split a class. */
async function tutorOf(roomId: string) {
  const participant = await participantOf(roomId);
  if (!participant || participant.role !== "tutor" || participant.invisible) return null;
  return participant;
}

/**
 * What the signed-in tutor's plan allows.
 *
 * Every uncertain answer is the free plan, and it never throws: a missing tutor
 * row, an unmigrated subscription table, a database that is down — all free.
 * Used by `openBreakoutsAction` and by nothing else in this file.
 */
async function planOf(): Promise<Entitlement> {
  try {
    const scope = await tutorScope();
    return scope ? await loadEntitlement(scope) : freeEntitlement();
  } catch {
    return freeEntitlement();
  }
}

/**
 * Open breakouts, and assign everybody in one go.
 *
 * The provider rooms are created here rather than on first join so that the
 * tutor learns immediately if the provider refuses — a student who gets a
 * token for a room that was never created sees a connection failure with no
 * sentence attached to it.
 */
export async function openBreakoutsAction({
  roomId,
  groups,
  minutes,
}: {
  roomId: string;
  groups: number;
  minutes: number;
}): Promise<void> {
  const tutor = await tutorOf(roomId);
  if (!tutor) return;

  /**
   * The only paywall in this file, and it opens nothing it cannot close.
   *
   * Refused silently, like every other refusal here — the panel belongs
   * behind a Pro notice in the UI, so a `void` that does nothing is what an
   * unlicensed POST deserves. Checked before the roster read, so a refusal
   * touches nothing and provisions no provider room.
   *
   * `recallBreakoutsAction` has no matching check, on purpose. Opening a split
   * is the feature; closing one is the way out, and a plan that lapses
   * mid-lesson must not strand a class in rooms the tutor can no longer reach.
   */
  if (!hasFeature(await planOf(), "breakout-rooms")) return;

  // Pressed again while a split runs — after a read of it that was refused,
  // say — it would deal the class into new groups under everybody's feet.
  if ((await breakoutStateOf(roomId)).open) return;

  let roster;
  try {
    const seated = await prisma.studioParticipant.findMany({
      where: { roomId, leftAt: null, invisible: false, removed: false, joinedAt: { not: null } },
      orderBy: { id: "asc" },
      select: { userId: true, role: true },
      take: BREAKOUT_EVENT_LIMIT,
    });
    // Somebody still knocking is not in the class, so not in a group either.
    const admitted = await Promise.all(seated.map((seat) => admittedTo(roomId, seat)));
    roster = seated.filter((_, index) => admitted[index]);
  } catch (error) {
    if (isStudioNotMigrated(error)) return;
    throw error;
  }

  // The same floor the UI applies, restated because a server action is a
  // public endpoint: two people in a room have nothing to break out of.
  if (!canOfferBreakouts(roster.length)) return;

  const count = clampGroups(groups);
  const length = clampMinutes(minutes);

  /**
   * The tutor is not assigned a group.
   *
   * They hop between them, which is the whole point of a tutor during
   * breakouts. Assigning them would drop them into group 1 and leave the
   * others unvisited.
   */
  const assignments = planAssignments(
    roster.filter((person) => person.role !== "tutor").map((person) => person.userId),
    count,
  );
  if (assignments.size === 0) return;

  const provider = getProvider();
  try {
    for (let index = 1; index <= count; index += 1) {
      const id = breakoutRoomId(roomId, index);
      if (!id) return;
      // Idempotent, and named deterministically — so this is also what a
      // reconnect hits, rather than a second room.
      await provider.ensureRoom(id);
    }
  } catch (error) {
    // No provider, or it refused: nothing is persisted, so the room is not
    // left claiming breakouts are open when no breakout exists.
    if (error instanceof ProviderUnavailable) return;
    throw error;
  }

  const now = new Date();
  try {
    // Both or neither: an `open` with no `assign` is a breakout nobody is in,
    // and the UI would show a running timer over an empty split.
    await prisma.$transaction(async (tx) => {
      await tx.studioEvent.create({
        data: {
          roomId,
          actorUserId: tutor.userId,
          kind: "breakout.open",
          payload: {
            groups: count,
            minutes: length,
            endsAt: breakoutEndsAt(now, length).toISOString(),
          },
        },
      });
      await tx.studioEvent.create({
        data: {
          roomId,
          actorUserId: tutor.userId,
          kind: "breakout.assign",
          payload: { assignments: Object.fromEntries(assignments) },
        },
      });
    });
  } catch (error) {
    if (isStudioNotMigrated(error)) return;
    throw error;
  }
}

/**
 * Bring everybody back.
 *
 * The event is what every client folds, and `endRoom` is what makes it true
 * for a client that is not listening — a tab that has frozen, or a student who
 * would rather stay in the side room. A recall that only asks politely is not
 * a recall.
 *
 * **No plan check here, ever.** Opening a breakout is a Pro feature; closing
 * one is not a feature at all, it is the way out. If a check ever appears, a
 * renewal that fails mid-lesson strands a class in side rooms the tutor can no
 * longer reach. `src/lib/tutor/__tests__/gates.test.ts` fails if one does.
 */
export async function recallBreakoutsAction({ roomId }: { roomId: string }): Promise<void> {
  const tutor = await tutorOf(roomId);
  if (!tutor) return;

  const state = await breakoutStateOf(roomId);

  try {
    await prisma.studioEvent.create({
      data: { roomId, actorUserId: tutor.userId, kind: "breakout.recall", payload: {} },
    });
  } catch (error) {
    if (isStudioNotMigrated(error)) return;
    throw error;
  }

  const provider = getProvider();
  for (let index = 1; index <= Math.max(state.groups, 0); index += 1) {
    const id = breakoutRoomId(roomId, index);
    if (!id) continue;
    // Best effort and after the write: if the provider is unreachable the
    // recall must still be in the record, or the room stays "in breakouts"
    // for ever on every client that folds the stream.
    await provider.endRoom(providerRoomName(id)).catch(() => undefined);
  }
}

/**
 * Where this caller stands: open or not, how long is left, which group is
 * theirs. The whole split only for the tutor.
 *
 * `null` for a refusal, never a closed split. Under load the session check
 * fails for people who are in the room, and "closed" told a student in a
 * breakout to come back; null tells them nothing, so they stay where they are.
 */
export async function breakoutStateAction({ roomId }: { roomId: string }): Promise<BreakoutView | null> {
  const participant = await participantOf(roomId);
  if (!participant) return null;

  const state = await breakoutStateOf(roomId);
  return viewFor(state, participant.userId, participant.role);
}

/**
 * A token for the breakout this caller was assigned to.
 *
 * `index` is accepted **only from the tutor**, who visits groups. For everybody
 * else the group comes from the assignment the tutor wrote, so there is no
 * argument by which a student can move themselves — which is the rule this
 * action exists to keep.
 *
 * The token is scoped to the breakout room alone: it is minted for the derived
 * room id, so what LiveKit is told is `ibgram-<parent>-b<n>`. It will not
 * admit anybody to `ibgram-<parent>`, and that is the vendor's own binding
 * rather than a check of ours.
 */
export async function joinBreakoutAction({
  roomId,
  index,
}: {
  roomId: string;
  index?: number;
}): Promise<{ token: string; url: string; providerRoomId: string; endsAt: string } | null> {
  // As joinStudio does: a stale snapshot is read again first, so the URL below
  // and the key getProvider() signs with come from the same read of the hub.
  await ensureProviderConfig();
  const status = providerStatus();
  if (!status.configured) return null;

  const participant = await participantOf(roomId);
  if (!participant || !isStudioRole(participant.role)) return null;
  // A class that has ended issues no more tokens, to any of its rooms.
  if (!(await liveRoom(roomId))) return null;

  const state = await breakoutStateOf(roomId);
  if (!state.open || !state.endsAt) return null;

  const wanted =
    participant.role === "tutor" ? index ?? 1 : state.assignments.get(participant.userId) ?? 0;
  const breakoutId = breakoutRoomId(roomId, wanted);
  if (!breakoutId || wanted > state.groups) return null;

  const grant: JoinGrant = {
    // The breakout's own id. `issueToken` runs it through `providerRoomName`,
    // the one naming scheme, so the token names the breakout and nothing else.
    roomId: breakoutId,
    userId: participant.userId,
    role: participant.role,
    ttlSeconds: TOKEN_TTL_SECONDS,
    canPublish: !participant.invisible,
    canModerate: participant.role === "tutor" && !participant.invisible,
    invisible: participant.invisible,
  };

  try {
    const provider = getProvider();
    // Idempotent: a reconnect lands in the same room because the name is a
    // function of the parent id and the group number.
    const { providerRoomId } = await provider.ensureRoom(breakoutId);
    const token = await provider.issueToken(
      grant,
      claimsFor(grant, new Date()),
      await participantDisplayName(participant.userId, participant.role),
    );
    return { token, url: status.url, providerRoomId, endsAt: state.endsAt.toISOString() };
  } catch (error) {
    if (error instanceof ProviderUnavailable) return null;
    throw error;
  }
}

/**
 * The fold, read from the stream.
 *
 * Newest first with a ceiling, then reversed: a class that somehow produced
 * hundreds of breakout events must fold its most recent ones, not its oldest
 * — starting mid-history would show a recalled breakout as open.
 */
async function breakoutStateOf(roomId: string) {
  let events;
  try {
    events = await prisma.studioEvent.findMany({
      where: { roomId, kind: { in: [...BREAKOUT_KINDS] } },
      orderBy: { at: "desc" },
      select: { kind: true, payload: true, at: true },
      take: BREAKOUT_EVENT_LIMIT,
    });
  } catch (error) {
    if (isStudioNotMigrated(error)) return BREAKOUTS_CLOSED;
    throw error;
  }
  return foldBreakouts([...events].reverse(), new Date());
}
