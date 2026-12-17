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
  // Nor does a parent sitting in: the answers are the students', as the
  // tutor's count is.
  if (!participant || participant.invisible || participant.role !== "student") return;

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
 *
 * Returns how many seats were muted: one, or none.
 */
export async function muteParticipantAction({
  roomId,
  identity,
}: {
  roomId: string;
  identity: string;
}): Promise<number> {
  const target = id(identity);
  if (!target) return 0;

  const actor = await moderatorOf(roomId);
  if (!actor) return 0;

  return (await muteSeats(roomId, actor, target)) ?? 0;
}

/**
 * "Mute students": every seat but a tutor's, in one press.
 *
 * The single mute above, seat by seat: the same rule against the same rows,
 * and a `moderation.mute` row for each seat it really muted. Only the asking
 * differs — the SFU is asked once for the whole room's tracks, not once a
 * seat, because its API is counted per minute across every class at once.
 *
 * Not a lock. Each of them can switch their microphone back on, as after the
 * single mute. Returns how many were muted, so the tutor reads a number
 * rather than assuming everybody — or null when nobody was asked: refused, or
 * the SFU did not answer. Zero then would tell the tutor the class was quiet
 * while every microphone was still open.
 */
export async function muteStudentsAction({ roomId }: { roomId: string }): Promise<number | null> {
  const actor = await moderatorOf(roomId);
  if (!actor) return null;

  return muteSeats(roomId, actor, null);
}

/**
 * Mute `target`'s microphone, or with no target everybody's but the tutors'.
 * How many seats it muted, or null when the SFU could not be asked.
 */
async function muteSeats(
  roomId: string,
  actor: { userId: string; role: string },
  target: string | null,
): Promise<number | null> {
  let room: { providerRoomId: string | null } | null = null;
  let seats: { userId: string; role: string }[] = [];
  try {
    room = await prisma.studioRoom.findUnique({
      where: { id: roomId },
      select: { providerRoomId: true },
    });
    seats = await prisma.studioParticipant.findMany({
      where: target ? { roomId, userId: target } : { roomId, role: { not: "tutor" } },
      select: { userId: true, role: true },
    });
  } catch (error) {
    if (isStudioNotMigrated(error)) return 0;
    throw error;
  }

  const providerRoomId = room?.providerRoomId;
  if (!providerRoomId) return 0;

  // The rule, against rows rather than against a payload.
  const roleOf = new Map(
    seats
      .filter((seat) =>
        mayMute(
          { identity: actor.userId, role: actor.role, canModerate: true },
          { identity: seat.userId, role: seat.role },
        ),
      )
      .map((seat) => [seat.userId, seat.role]),
  );
  if (roleOf.size === 0) return 0;

  const config = readProviderConfig();
  if (!config) return null;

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

  /**
   * Already gone, already muted, or the provider refused.
   *
   * Swallowed for the same reason `removeParticipant` swallows: the microphone
   * icon on the tile is the honest feedback either way — it moves when the SFU
   * says the track is muted, and not before. Only the room's count says so: a
   * list that could not be read is not a class with nothing to mute.
   */
  const people = await (target
    ? client.getParticipant(providerRoomId, target).then((one) => [one])
    : client.listParticipants(providerRoomId)
  ).catch(() => null);
  if (!people) return null;

  let seatsMuted = 0;
  // ponytail: one seat after another, which keeps a class of thirty within a
  // second or two; `Promise.all` if a bigger class finds that slow.
  for (const person of people) {
    const role = roleOf.get(person.identity);
    if (role === undefined) continue;
    let muted = 0;
    try {
      for (const track of person.tracks) {
        if (track.source !== TrackSource.MICROPHONE || track.muted) continue;
        await client.mutePublishedTrack(providerRoomId, person.identity, track.sid, true);
        muted += 1;
      }
    } catch {
      // As above. One seat that refuses does not leave the rest of the class unmuted.
    }
    if (muted === 0) continue;
    await write(roomId, actor.userId, "moderation.mute", { target: person.identity, role });
    seatsMuted += 1;
  }
  return seatsMuted;
}
