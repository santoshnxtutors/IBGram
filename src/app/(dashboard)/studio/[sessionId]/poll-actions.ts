"use server";

import { prisma } from "@/lib/db";
import { mayMute } from "@/lib/studio/moderation";
import { MAX_OPTIONS, MAX_QUESTION_LENGTH, POLL_SHAPES, isChoice } from "@/lib/studio/polls";
import { readProviderConfig } from "@/lib/studio/provider";
import { isStudioNotMigrated } from "@/lib/studio/provision";
import { participantOf } from "@/lib/studio/seat";

/**
 * The polls' and the moderation's writes — the evidence, and the one real mute.
 *
 * ## Why these exist at all, given the data channel carries the feature
 *
 * §5.7.8 decided the Studio does **not** record, and named this event stream
 * as the deliberate substitute: *"hand raises, poll results and every
 * moderation action — append-only and timestamped."* So the distribution a
 * tutor reads off the screen is the feature, and the `StudioEvent` row is the
 * point. A dispute six weeks later reads rows, not a React state.
 *
 * ## Every one of these re-checks who is calling
 *
 * A `"use server"` module is a public POST endpoint. `roomId` is a claim and
 * nothing more, none of these takes a `userId`, and refusals return `void` so
 * a caller probing room ids learns nothing. The seat comes from the shared
 * `participantOf` in `@/lib/studio/seat`: the copies it replaced had drifted,
 * and not one of them refused a seat ops had removed.
 *
 * ## The mute is the only action that reaches the SFU
 *
 * `livekit-client` cannot mute somebody else: `setEnabled(false)` on a remote
 * publication only stops the track reaching the caller, so a button wired to
 * it would tell a tutor they had silenced a student the rest of the class can
 * still hear. The real mute needs the API secret, which lives here, so it is
 * `mutePublishedTrack` on the server and the SFU's own `TrackMuted` event is
 * what updates every screen. Spotlight is only a layout opinion and travels
 * over the data channel instead.
 */

/**
 * The same rule `decideJoin` applies when it mints `canModerate`, restated.
 *
 * Only the tutor, and never an invisible observer: staff reach a room to watch
 * or to help, and an unseen presence able to act on the lesson is a much
 * larger power than the one their permission grants.
 */
async function moderatorOf(roomId: string) {
  const participant = await participantOf(roomId);
  if (!participant || participant.role !== "tutor" || participant.invisible) return null;
  return participant;
}

/** Add a row to the record, or with a `rowId` keep that one row current. */
async function write(
  roomId: string,
  actorUserId: string,
  kind: string,
  payload: object,
  rowId?: string,
): Promise<void> {
  const data = { roomId, actorUserId, kind, payload: payload as never };
  try {
    if (rowId) {
      await prisma.studioEvent.upsert({
        where: { id: rowId },
        create: { id: rowId, ...data },
        update: { payload: data.payload, at: new Date() },
      });
    } else {
      await prisma.studioEvent.create({ data });
    }
  } catch (error) {
    // A database without the Phase 11 migration must not throw into a live
    // lesson: the poll still ran on the data channel, and only the evidence
    // row is lost. Caught by code, never by message text.
    if (isStudioNotMigrated(error)) return;
    throw error;
  }
}

/** Trim and cap anything that reaches a column. */
function id(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, 64) : "";
}

/* -------------------------------------------------------------------------- */
/* Polls                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Record that a poll was fired.
 *
 * The correct answer **is** persisted, unlike on the wire. Nothing serves
 * `StudioEvent` to a student — the only readers are the lesson note and the
 * admin wall — and without it the recap can say "three chose B" but never
 * "three got it wrong", which is the sentence the tutor needs.
 */
export async function openPollAction({
  roomId,
  pollId,
  shape,
  question,
  answer,
}: {
  roomId: string;
  pollId: string;
  shape: string;
  question: string;
  answer?: number | null;
}): Promise<void> {
  // Allow-listed rather than written through: this string lands in a payload
  // the recap reads back by shape.
  if (!(POLL_SHAPES as readonly string[]).includes(shape)) return;
  const pollShape = shape as (typeof POLL_SHAPES)[number];

  const text = typeof question === "string" ? question.trim().slice(0, MAX_QUESTION_LENGTH) : "";
  if (!text) return;

  const key = id(pollId);
  if (!key) return;

  const participant = await moderatorOf(roomId);
  if (!participant) return;

  await write(roomId, participant.userId, "poll.open", {
    pollId: key,
    shape: pollShape,
    question: text,
    answer: answer !== undefined && answer !== null && isChoice(pollShape, answer) ? answer : null,
  });
}

/**
 * Record one vote.
 *
 * One row per person and poll, holding the answer they settled on. The *live*
 * count is a Map keyed by identity, where a second vote replaces the first —
 * see `castVote` — and this is the same rule: two presses are one vote, and
 * tapping all lesson does not fill the table. Older rooms hold a row per press,
 * so anything reading these back still takes the last row per actor.
 */
export async function votePollAction({
  roomId,
  pollId,
  shape,
  choice,
}: {
  roomId: string;
  pollId: string;
  shape: string;
  choice: number;
}): Promise<void> {
  if (!(POLL_SHAPES as readonly string[]).includes(shape)) return;
  if (!isChoice(shape as (typeof POLL_SHAPES)[number], choice)) return;

  const key = id(pollId);
  if (!key) return;

  const participant = await participantOf(roomId);
  // An observer votes in nothing. Their token forbids publishing and the SFU
  // drops it; this is the check at the entry point a UI bug would bypass.
  if (!participant || participant.invisible) return;

  await write(
    roomId,
    participant.userId,
    "poll.vote",
    { pollId: key, choice, role: participant.role },
    // The browser's poll id goes last: whatever it says, the row is in this
    // room and the voter's own.
    `poll.vote:${roomId}:${participant.userId}:${key}`,
  );
}

export async function closePollAction({
  roomId,
  pollId,
}: {
  roomId: string;
  pollId: string;
}): Promise<void> {
  const key = id(pollId);
  if (!key) return;

  const participant = await moderatorOf(roomId);
  if (!participant) return;

  await write(roomId, participant.userId, "poll.close", { pollId: key });
}

/**
 * Record that the tutor chose to show the class.
 *
 * Persisted separately from the close because the decision is the interesting
 * part: §7 T6 gives the tutor the choice precisely because, in a class of two,
 * showing one wrong answer names the student who gave it. A row saying the
 * distribution was shown is a row saying that decision was taken.
 */
export async function revealPollAction({
  roomId,
  pollId,
  counts,
}: {
  roomId: string;
  pollId: string;
  counts: number[];
}): Promise<void> {
  const key = id(pollId);
  if (!key) return;

  // A ceiling, because this is a public endpoint taking an array. No shape has
  // more than five options, so anything longer is a crafted call.
  if (!Array.isArray(counts) || counts.length === 0 || counts.length > MAX_OPTIONS) return;
  if (!counts.every((n) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 10_000)) {
    return;
  }

  const participant = await moderatorOf(roomId);
  if (!participant) return;

  await write(roomId, participant.userId, "poll.reveal", { pollId: key, counts });
}

/* -------------------------------------------------------------------------- */
/* Moderation                                                                 */
/* -------------------------------------------------------------------------- */

/** Record who was pinned as the main tile. `identity` empty clears it. */
export async function spotlightAction({
  roomId,
  identity,
}: {
  roomId: string;
  identity: string;
}): Promise<void> {
  const target = id(identity);

  const participant = await moderatorOf(roomId);
  if (!participant) return;

  await write(roomId, participant.userId, "spotlight", { target: target || null });
}

/**
 * Actually mute somebody, at the SFU.
 *
 * The identity LiveKit knows is the user id — `tokens.ts` sets
 * `identity: claims.sub` — so the target is looked up as a participant of this
 * room and their role is read from the database rather than taken from the
 * caller. That is where *"a student can never mute the tutor"* is finally
 * enforced: `mayMute` is checked in the UI as a courtesy, on the wire as a
 * second pass, and here against rows, which is the only one that cannot be
 * bypassed by editing a browser.
 *
 * No `StudioEvent` row is written unless a track was really muted. A row
 * claiming a moderation action that did not happen is worse than no row, in
 * the one table that exists to settle disputes.
 */
export async function muteParticipantAction({
  roomId,
  identity,
}: {
  roomId: string;
  identity: string;
}): Promise<void> {
  const target = id(identity);
  if (!target) return;

  const actor = await moderatorOf(roomId);
  if (!actor) return;

  let room: { providerRoomId: string | null } | null = null;
  let targetRow: { userId: string; role: string } | null = null;
  try {
    room = await prisma.studioRoom.findUnique({
      where: { id: roomId },
      select: { providerRoomId: true },
    });
    targetRow = await prisma.studioParticipant.findUnique({
      where: { roomId_userId: { roomId, userId: target } },
      select: { userId: true, role: true },
    });
  } catch (error) {
    if (isStudioNotMigrated(error)) return;
    throw error;
  }

  if (!room?.providerRoomId || !targetRow) return;

  // The rule, against rows rather than against a payload.
  if (
    !mayMute(
      { identity: actor.userId, role: actor.role, canModerate: true },
      { identity: targetRow.userId, role: targetRow.role },
    )
  ) {
    return;
  }

  const config = readProviderConfig();
  if (!config) return;

  /**
   * `livekit-server-sdk` imported lazily, as `provider.ts` does.
   *
   * A top-level import drags the SDK and its protobuf runtime into every
   * module graph that reaches this route. Node caches the resolved module, so
   * the cost is once per process.
   */
  const { RoomServiceClient, TrackSource } = await import("livekit-server-sdk");
  // The REST API is https, while clients connect over wss. Same host.
  const client = new RoomServiceClient(
    config.url.replace(/^ws/, "http"),
    config.apiKey,
    config.apiSecret,
  );

  let muted = 0;
  try {
    const info = await client.getParticipant(room.providerRoomId, target);
    for (const track of info.tracks) {
      if (track.source !== TrackSource.MICROPHONE || track.muted) continue;
      await client.mutePublishedTrack(room.providerRoomId, target, track.sid, true);
      muted += 1;
    }
  } catch {
    /**
     * Already gone, already muted, or the provider refused.
     *
     * Swallowed for the same reason `removeParticipant` swallows: the tutor
     * has nothing useful to do with a failure, and the microphone icon on the
     * tile is the honest feedback either way — it moves when the SFU says the
     * track is muted, and not before.
     */
  }

  if (muted === 0) return;
  await write(roomId, actor.userId, "moderation.mute", { target, role: targetRow.role });
}
