/**
 * What a thread is, who is in it, and who may see whom.
 *
 * Pure types and pure functions only — no Prisma import, no `server-only`.
 * Two reasons, both learned the hard way in earlier phases: a `server-only`
 * module cannot be imported by a CLI script, and a visibility rule that needs
 * a database to evaluate cannot be unit tested, which means in practice it is
 * not tested.
 *
 * The rules here decide who can read a parent's conversation. That makes this
 * the most security-relevant file in Phase 7, so every rule is a function over
 * plain data, and every one has a test.
 */

/** Every kind of thread. */
export const THREAD_KINDS = ["tutoring", "support", "team", "broadcast", "family"] as const;
export type ThreadKind = (typeof THREAD_KINDS)[number];

export const THREAD_KIND_LABELS: Record<ThreadKind, string> = {
  tutoring: "Tutoring",
  support: "Support",
  team: "Team",
  broadcast: "Broadcast",
  // A parent and their child's tutor (src/app/(dashboard)/parent/_lib/parent-threads.ts).
  // Not `tutoring`: that kind mirrors `Conversation` one-to-one for the verifier.
  family: "Parent and tutor",
};

/** Every role a participant can hold. */
export const PARTICIPANT_ROLES = ["student", "tutor", "parent", "staff", "observer"] as const;
export type ParticipantRole = (typeof PARTICIPANT_ROLES)[number];

export type ThreadStatus = "active" | "closed";

export function isThreadKind(value: unknown): value is ThreadKind {
  return typeof value === "string" && (THREAD_KINDS as readonly string[]).includes(value);
}

export function isParticipantRole(value: unknown): value is ParticipantRole {
  return typeof value === "string" && (PARTICIPANT_ROLES as readonly string[]).includes(value);
}

/**
 * The minimum a participant row has to carry for the rules below.
 *
 * Deliberately a structural subset of the Prisma row rather than the row
 * itself: a caller can pass a `select`ed slice, and a test can pass a literal.
 */
export type ParticipantLike = {
  userId: string;
  role: string;
  invisible: boolean;
  leftAt?: Date | null;
};

export type ThreadLike = {
  kind: string;
  status: string;
};

/**
 * Who is asking.
 *
 * Staff carry their capability set, because "can this person read this thread"
 * depends on a grant and not on a role name. `capabilities` is a set of the
 * dotted strings in `src/app/admin/_lib/capabilities.ts`; this module does not
 * import that file, so a capability it does not recognise is simply a string
 * it does not find.
 */
export type Viewer =
  | { kind: "user"; userId: string }
  | { kind: "staff"; userId: string; staffId: string; capabilities: ReadonlySet<string> };

export const CAP_VIEW = "convos.view";
export const CAP_SEND = "convos.send";

function has(viewer: Viewer, capability: string): boolean {
  return viewer.kind === "staff" && viewer.capabilities.has(capability);
}

/** Is this viewer a participant who has not left? */
export function participantFor(
  participants: readonly ParticipantLike[],
  viewer: Viewer,
): ParticipantLike | null {
  return participants.find((p) => p.userId === viewer.userId && !p.leftAt) ?? null;
}

/**
 * The participant list to SHOW this viewer.
 *
 * An invisible participant is an operations observer, and the whole point of
 * the flag is that the student and tutor do not know they are there. Three
 * things follow, and all three are tested:
 *
 *   1. a normal user never sees an invisible row;
 *   2. staff holding `convos.view` see every row, because an observer who is
 *      invisible to the ops team as well is an observer nobody can hold to
 *      account;
 *   3. an invisible observer sees THEMSELF, because a list that hides you from
 *      you reads as a bug and invites somebody to "fix" it by dropping the
 *      flag.
 *
 * Someone who has left is also dropped from the visible list, but their row is
 * never deleted — a thread has to keep its history of who was in it.
 */
export function visibleParticipants<T extends ParticipantLike>(
  participants: readonly T[],
  viewer: Viewer,
): T[] {
  if (has(viewer, CAP_VIEW)) return participants.filter((p) => !p.leftAt);
  return participants.filter((p) => !p.leftAt && (!p.invisible || p.userId === viewer.userId));
}

/**
 * May this viewer read this thread?
 *
 * Staff with `convos.view` may read any thread. That is a real power and it is
 * why every such read writes an `AccessLog` row at the call site — the
 * capability decides whether it is allowed, the log decides whether it is
 * accountable, and the two are not the same question.
 */
export function canRead(
  thread: ThreadLike,
  participants: readonly ParticipantLike[],
  viewer: Viewer,
): boolean {
  if (has(viewer, CAP_VIEW)) return true;
  return participantFor(participants, viewer) !== null;
}

export type SendRefusal =
  | "not-a-participant"
  | "thread-closed"
  | "left-thread"
  | "observer-cannot-send"
  | "broadcast-is-one-way";

/**
 * May this viewer post into this thread, and if not, why not?
 *
 * Returns the reason rather than a boolean. A chat box that greys out with no
 * explanation generates a support ticket every time, and the reasons here are
 * each things a person can act on: the thread was closed, you are observing,
 * this is a broadcast.
 *
 * `convos.send` does NOT bypass "closed". A closed thread is closed for
 * everybody — reopening it is a deliberate act with an audit row, not a side
 * effect of having a capability.
 */
export function sendRefusal(
  thread: ThreadLike,
  participants: readonly ParticipantLike[],
  viewer: Viewer,
): SendRefusal | null {
  if (thread.status === "closed") return "thread-closed";

  // A broadcast is one sender to many recipients. Letting a recipient reply
  // would turn one announcement into a thread with four hundred participants
  // in it, every one of whom would be emailed about every reply.
  if (thread.kind === "broadcast" && !has(viewer, CAP_SEND)) return "broadcast-is-one-way";

  const mine = participants.find((p) => p.userId === viewer.userId);
  if (mine?.leftAt) return "left-thread";

  if (mine) {
    // An observer joined to read, not to speak. Posting as an invisible
    // participant would put a message in the thread from somebody the student
    // cannot see in the participant list, which is indefensible.
    if (mine.role === "observer" || mine.invisible) return "observer-cannot-send";
    return null;
  }

  // Not a participant. Staff holding `convos.send` may still post — that is
  // how operations joins a thread — but joining is visible: the caller adds a
  // non-invisible participant row and a system line first.
  return has(viewer, CAP_SEND) ? null : "not-a-participant";
}

export const SEND_REFUSAL_MESSAGES: Record<SendRefusal, string> = {
  "not-a-participant": "You are not part of this conversation.",
  "thread-closed": "This conversation is closed. Reopen it to send a message.",
  "left-thread": "You left this conversation.",
  "observer-cannot-send": "You are observing this conversation and cannot post in it.",
  "broadcast-is-one-way": "This is an announcement. Replies are not delivered.",
};

/** May this viewer post into this thread? */
export function canSend(
  thread: ThreadLike,
  participants: readonly ParticipantLike[],
  viewer: Viewer,
): boolean {
  return sendRefusal(thread, participants, viewer) === null;
}

/**
 * Is this viewer reading a thread they are not in?
 *
 * The call sites use this to decide whether to write an `AccessLog` row. It is
 * a separate question from `canRead`: a tutor reading their own thread is
 * ordinary use and logging it would bury the one read that matters in
 * thousands that do not.
 */
export function isPrivilegedRead(
  participants: readonly ParticipantLike[],
  viewer: Viewer,
): boolean {
  if (viewer.kind !== "staff") return false;
  const mine = participantFor(participants, viewer);
  return mine === null || mine.invisible;
}

/**
 * How long a support thread has been waiting for its first staff reply.
 *
 * Null once somebody has answered, and null for a thread that is not waiting
 * on operations — so a non-null value always means "nobody has replied yet",
 * which is what the inbox sorts by.
 */
export function unansweredMinutes(
  thread: { kind: string; status: string; firstStaffReplyAt?: Date | null; createdAt: Date },
  now: Date,
): number | null {
  if (thread.kind !== "support") return null;
  if (thread.status === "closed") return null;
  if (thread.firstStaffReplyAt) return null;
  return Math.max(0, Math.floor((now.getTime() - thread.createdAt.getTime()) / 60_000));
}

/** The SLA bands the inbox colours by. */
export type SlaBand = "fresh" | "due" | "breached";

/**
 * Four hours to first reply, eight to breach.
 *
 * Stated here as named constants rather than typed into the inbox query, so
 * the badge, the filter and the notification rule cannot drift apart and start
 * disagreeing about whether a thread is late.
 */
export const SLA_DUE_MINUTES = 240;
export const SLA_BREACH_MINUTES = 480;

export function slaBand(minutes: number | null): SlaBand | null {
  if (minutes === null) return null;
  if (minutes >= SLA_BREACH_MINUTES) return "breached";
  if (minutes >= SLA_DUE_MINUTES) return "due";
  return "fresh";
}
