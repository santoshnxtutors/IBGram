/**
 * Who may enter a Studio room, and for how long.
 *
 * Pure: no Prisma, no network, no clock of its own — `now` is always a
 * parameter. That is what makes the security model testable rather than
 * trusted, and §5.7's test list says if one Phase 11 test must never be
 * deleted it is this one.
 *
 * ## What a join token is
 *
 * A bearer credential that lets somebody into a live class. It is handed to a
 * browser, so it will end up in a URL bar, a history file, a screenshot and a
 * forwarded message. Every property below exists because of that:
 *
 *   - **short-lived** — minutes, not hours, so a leaked link is stale before
 *     it is useful;
 *   - **bound to one participant AND one room** — not "a token for the room",
 *     which is a token anybody can pass on;
 *   - **carrying a role claim** — a student's token must not open a tutor's
 *     controls, and the claim is signed rather than asked for at the far end;
 *   - **refused after the class ends** — a recording would not exist, but a
 *     room somebody can re-enter at midnight is its own problem.
 *
 * ## Why this file does not sign anything
 *
 * Signing needs the LiveKit API secret, which is a credential this repository
 * does not have and must not invent. So this module decides **what the claims
 * are and whether a request is allowed**; `issueJoinToken` in the adapter
 * turns an approved grant into a signed JWT. Splitting it this way means every
 * rule here is unit-testable with no account, and the only untested line is
 * the signature call itself.
 */

/** Roles a room understands. Mirrors `StudioParticipant.role`. */
export const STUDIO_ROLES = ["tutor", "student", "parent", "staff"] as const;
export type StudioRole = (typeof STUDIO_ROLES)[number];

export function isStudioRole(value: unknown): value is StudioRole {
  return typeof value === "string" && (STUDIO_ROLES as readonly string[]).includes(value);
}

/**
 * How early the doors open, and how long a token lives.
 *
 * Ten minutes before, matching the "Join at T−10m" both dashboards promise. A
 * tutor arriving early to set up a board is the normal case, not an edge one.
 *
 * The token itself lives five minutes: long enough to survive a slow page load
 * and a retry, short enough that a link pasted into a chat is already dead.
 * It is deliberately shorter than the join window — a token is a key, not an
 * invitation, and reissuing one is free.
 */
export const DOORS_OPEN_MINUTES_BEFORE = 10;
export const TOKEN_TTL_SECONDS = 300;

/**
 * How long after the scheduled end a room still accepts a join.
 *
 * Classes overrun. Cutting the tutor off at the exact minute would end a
 * lesson mid-sentence, so there is a grace period — but it is bounded, because
 * "the room is open for ever" is how a class becomes a hangout nobody is
 * supervising.
 */
export const GRACE_MINUTES_AFTER = 15;

export type RoomLike = {
  id: string;
  /** "scheduled" | "open" | "live" | "ended" */
  status: string;
  scheduledAt: Date;
  durationMinutes: number;
};

export type ParticipantLike = {
  userId: string;
  role: string;
  invisible?: boolean;
  /**
   * When they last left. Kept because `attendance.ts` reads it to measure
   * presence — it is NOT a permission, and `decideJoin` deliberately ignores
   * it. See the note there.
   */
  leftAt?: Date | null;
  /**
   * Put out of the room by a moderator, as opposed to having left.
   *
   * The one state that bars a rejoin. Separate from `leftAt` because the two
   * facts are different and conflating them locked tutors out of their own
   * lessons for pressing "Leave".
   */
  removed?: boolean;
  /**
   * Let in by the tutor.
   *
   * Only consulted for a role that has to wait — see `needsAdmission`. The
   * caller computes it from the lobby's own event records
   * (`isAdmitted` in `lobby.ts`); `decideJoin` stays pure.
   */
  admitted?: boolean;
};

export type JoinRefusal =
  | "not-a-participant"
  | "waiting-for-admission"
  | "left-the-room"
  | "too-early"
  | "too-late"
  | "room-ended"
  | "unknown-role";

export const JOIN_REFUSAL_MESSAGES: Record<JoinRefusal, string> = {
  "not-a-participant": "You are not in this class.",
  "waiting-for-admission": "Your tutor has been told you are here and will let you in.",
  "left-the-room": "You were removed from this class.",
  "too-early": "This class has not opened yet. The room unlocks ten minutes before it starts.",
  "too-late": "This class has finished.",
  "room-ended": "This class has been ended by the tutor.",
  "unknown-role": "Your role in this class is not recognised, so no room can be opened for you.",
};

export type JoinGrant = {
  roomId: string;
  userId: string;
  role: StudioRole;
  /** Seconds. The caller turns this into an `exp` claim. */
  ttlSeconds: number;
  /**
   * May this participant publish audio and video?
   *
   * An invisible observer may not — and that is not a UI preference. A
   * publishing observer would appear in the room they are supposed to be
   * invisible in, which turns a logged, accountable read into a surprise
   * presence in somebody's lesson.
   */
  canPublish: boolean;
  /** May this participant end the class, mute or remove others? */
  canModerate: boolean;
  /** Hidden from the participant list the others are shown. */
  invisible: boolean;
};

export type JoinDecision = { ok: true; grant: JoinGrant } | { ok: false; reason: JoinRefusal };

/** The instant the doors unlock. */
export function doorsOpenAt(room: Pick<RoomLike, "scheduledAt">): Date {
  return new Date(room.scheduledAt.getTime() - DOORS_OPEN_MINUTES_BEFORE * 60_000);
}

/** The instant the room stops accepting joins. */
export function doorsCloseAt(room: Pick<RoomLike, "scheduledAt" | "durationMinutes">): Date {
  const minutes = Number.isFinite(room.durationMinutes) ? Math.max(0, room.durationMinutes) : 0;
  return new Date(room.scheduledAt.getTime() + (minutes + GRACE_MINUTES_AFTER) * 60_000);
}

/**
 * May this person enter this room right now?
 *
 * Order matters, and it is not arbitrary: identity is checked before time.
 * Telling a stranger "this class has not started yet" confirms the class
 * exists and when it is — so somebody probing a room id learns something.
 * "You are not in this class" is the same answer whether the room is open,
 * closed, or about to start.
 */
/**
 * Who has to wait to be let in.
 *
 * A student and a parent knock; a tutor opens the room and staff observe it.
 * An invisible observer never waits, because they are never in the queue —
 * their presence is a thing the room must not be asked about.
 */
export function needsAdmission(participant: { role: string; invisible?: boolean }): boolean {
  if (participant.invisible === true) return false;
  return participant.role === "student" || participant.role === "parent";
}

export function decideJoin(
  room: RoomLike,
  participants: readonly ParticipantLike[],
  userId: string,
  now: Date,
): JoinDecision {
  const mine = participants.find((p) => p.userId === userId);
  if (!mine) return { ok: false, reason: "not-a-participant" };

  /**
   * A REMOVAL sticks. Leaving does not.
   *
   * This used to refuse on `leftAt`, on the reasoning that the column is set
   * by a removal as well as by a departure, so one check covered both. The
   * cost of that shortcut was severe and silent: `leaveStudio` sets `leftAt`
   * for ANY exit, so a tutor who pressed "Leave" to refill a glass of water —
   * or mis-tapped it on a phone — was locked out of a lesson a family had
   * paid for, permanently, and told "you left this class" as though it were a
   * rule rather than a bug.
   *
   * Rejoining is the ordinary case, not the exception: the transaction in
   * `joinStudio` already counts rejoins rather than creating a second row,
   * precisely because a flaky connection is expected.
   *
   * Removal gets its own flag, passed in by the caller, because it is a
   * different fact. Nothing in the product removes anybody yet — the
   * `removeParticipant` adapter has no caller — so until it does, this is the
   * hook it will use rather than a borrowed column.
   */
  if (mine.removed) return { ok: false, reason: "left-the-room" };

  if (!isStudioRole(mine.role)) return { ok: false, reason: "unknown-role" };

  // A tutor ending the class closes it for everybody, including late arrivals.
  if (room.status === "ended") return { ok: false, reason: "room-ended" };

  if (now.getTime() < doorsOpenAt(room).getTime()) return { ok: false, reason: "too-early" };
  if (now.getTime() > doorsCloseAt(room).getTime()) return { ok: false, reason: "too-late" };

  /**
   * Admission is checked LAST, and the order is the point.
   *
   * It used to sit above the three checks below, which read naturally — who
   * are you, then may you come in — and was wrong for one reason: admission
   * is the only TRANSIENT refusal here. `room-ended`, `too-early` and
   * `too-late` are all final, and the waiting room this refusal opens is a
   * page that knocks and then waits for the door.
   *
   * So a student who missed a class by four hours was sent to a waiting room
   * instead of being told the classroom had closed. Nobody was coming. They
   * would have sat there — knocking into a room whose tutor had gone home —
   * until they gave up, and the state they were shown said the opposite of
   * what was true.
   *
   * Checked after the clock, the final answers win and only a class that is
   * genuinely open puts anybody at a door.
   */
  /**
   * The waiting room has to actually hold the door.
   *
   * This check did not exist, and its absence made the lobby decorative: a
   * student who opened the link was connected to the SFU with `canPublish`
   * BEFORE the tutor admitted them. They could see the tutor, hear the tutor,
   * and unmute — while their own screen said "Waiting to come in". In a
   * product with children in it, a waiting room that is a caption printed over
   * a live room is the worst kind of wrong: it is the reassurance without the
   * protection.
   *
   * Enforced in the TOKEN, not in the UI. Admission has to change what the SFU
   * will accept, or it is a suggestion that devtools can decline.
   *
   * `needsAdmission` is deliberately role-based rather than "anybody not a
   * tutor": a tutor cannot be made to wait for themselves, and an invisible
   * observer is never in the queue at all (see `waitingFrom`) — asking a tutor
   * to admit somebody they are not supposed to know is there would reveal
   * them, which §5.4 forbids.
   */
  if (needsAdmission(mine) && mine.admitted !== true) {
    return { ok: false, reason: "waiting-for-admission" };
  }


  const invisible = mine.invisible === true;

  return {
    ok: true,
    grant: {
      roomId: room.id,
      userId,
      role: mine.role,
      ttlSeconds: TOKEN_TTL_SECONDS,
      // An invisible observer never publishes. See the note on `canPublish`.
      canPublish: !invisible,
      /**
       * Only the tutor moderates — not staff.
       *
       * Staff reach a room to observe or to help, and both are compatible with
       * watching. Letting an observer mute or remove somebody would make an
       * invisible presence able to act on the room, which is a different and
       * much larger power than the one `convos.view` grants. An ops member who
       * genuinely needs to intervene joins visibly, which is a deliberate act
       * with its own audit row.
       */
      canModerate: mine.role === "tutor" && !invisible,
      invisible,
    },
  };
}

/**
 * The claims a signed token carries.
 *
 * Returned as data so the adapter's only job is to sign it. Nothing here is
 * secret; the signature is what makes it unforgeable, and the short `exp` is
 * what makes a leak survivable.
 */
export type TokenClaims = {
  sub: string;
  room: string;
  role: StudioRole;
  canPublish: boolean;
  canModerate: boolean;
  /** Seconds since the epoch. */
  exp: number;
  iat: number;
};

export function claimsFor(grant: JoinGrant, now: Date): TokenClaims {
  const issued = Math.floor(now.getTime() / 1000);
  return {
    sub: grant.userId,
    room: grant.roomId,
    role: grant.role,
    canPublish: grant.canPublish,
    canModerate: grant.canModerate,
    iat: issued,
    exp: issued + grant.ttlSeconds,
  };
}

/**
 * Is a token still usable?
 *
 * Checked on the way in as well as trusted at the far end, because a token
 * that is merely expired should be refused with a sentence somebody can act on
 * ("ask for a new link") rather than an opaque provider error.
 *
 * The room is checked too: a token minted for room A must never open room B,
 * however valid its signature. That is the difference between a key to a door
 * and a key to the building.
 */
export function tokenIsUsable(
  claims: Pick<TokenClaims, "exp" | "room">,
  roomId: string,
  now: Date,
): boolean {
  if (claims.room !== roomId) return false;
  return claims.exp * 1000 > now.getTime();
}
