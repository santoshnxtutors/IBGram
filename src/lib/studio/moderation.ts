/**
 * Who may do what to whom inside a classroom.
 *
 * The rule the rest of this file exists for: **a student can never mute the
 * tutor.** Everything here is a consequence of that one sentence and of the
 * three different ways it can be attempted — a UI bug, a forged packet, and a
 * server action somebody calls directly.
 *
 * ## The actor's ROLE is checked, not only their claim
 *
 * `canModerate` arrives from the signed token claims, which is trustworthy on
 * the server and merely *present* in the browser: a client can set a boolean
 * on an object it owns. So every rule here checks the role as well, and the
 * two clauses are independent. A student whose client has convinced itself it
 * may moderate still fails on the role.
 *
 * ## The TARGET's role is often unknown, and that is fine
 *
 * A browser is never told anybody else's role — the participant list carries
 * identities and names, not permissions. So the client-side call passes no
 * role, and `mayMute` answers on the actor alone, which is enough to render
 * the button honestly. The authoritative check is `poll-actions.ts`, which
 * looks both parties up in `StudioParticipant` and calls this same function
 * with both roles. One rule, two call sites, no second implementation to
 * drift.
 *
 * ## Nothing on this topic carries a mute
 *
 * `livekit-client` cannot mute somebody else: `setEnabled(false)` only stops
 * the track reaching the caller. A mute crossing the data channel would be a
 * UI claiming a moderation action that never happened — the student would go
 * on talking, audible to everybody, while the tutor's screen said "muted". So
 * the wire has no such message, `parseModeration` refuses one, and a mute is
 * a server action against the SFU.
 */

/** Its own topic, so a moderation packet is never read as chat. */
export const MODERATION_TOPIC = "moderation";

/**
 * What a participant looks like to these rules.
 *
 * Structural rather than imported from LiveKit: the server calls these with
 * `StudioParticipant` rows and the browser calls them with
 * `RemoteParticipant`s, and neither should have to be converted into the
 * other's shape to ask a permission question.
 */
export type Actor = {
  identity: string;
  role?: string;
  /** From the signed token claims. A claim in the browser, a fact on the server. */
  canModerate?: boolean;
};

export type Target = {
  identity: string;
  /** Absent when the caller is a browser, which is not told anybody's role. */
  role?: string;
};

/** The only role that may act on other people in a room. */
function isTutor(actor: Actor): boolean {
  return actor.role === "tutor" && actor.canModerate === true;
}

/**
 * Did the tutor send this data packet?
 *
 * Read off LiveKit's record of the SENDER, never the body: `provider.ts` signs
 * the role into the token's attributes, and a participant cannot rewrite its
 * own without `canUpdateOwnMetadata`, which nobody is granted. The tutor-only
 * frames — a poll opening, the spotlight, a hand lowered, a past-paper
 * question — are dropped from anybody else, so a student cannot replace a
 * running poll or push a question onto the tutor's screen.
 */
export function fromTutor(sender?: { attributes?: Readonly<Record<string, string>> } | null): boolean {
  return sender?.attributes?.role === "tutor";
}

/**
 * May `actor` mute `target`?
 *
 * Four refusals, each for its own reason:
 *
 *   1. **The actor is not a tutor.** Covers the student, the forged student
 *      and the invisible observer in one clause — `decideJoin` gives staff
 *      `canModerate: false` deliberately, because watching is not acting.
 *   2. **The target is the actor.** Muting yourself is the microphone button.
 *      Routing it through moderation would leave an audit entry that reads
 *      like one person silencing another.
 *   3. **The target is a tutor.** Nobody mutes a tutor, including another
 *      tutor in a co-taught class. There is no scenario in this product where
 *      one teacher silencing another mid-lesson is the right answer, and the
 *      cost of allowing it is a co-teaching session that becomes an argument.
 *   4. **There is no target.** An empty identity would mute whoever the SFU
 *      resolved an empty string to.
 */
export function mayMute(actor: Actor, target: Target): boolean {
  if (!isTutor(actor)) return false;

  const identity = (target.identity ?? "").trim();
  if (!identity) return false;
  if (identity === actor.identity) return false;

  // Unknown is allowed: the browser does not know, and the server — which
  // does — calls this again with the role filled in.
  if (target.role === "tutor") return false;

  return true;
}

/**
 * May `actor` move the whole class's attention onto one person?
 *
 * Tutor only. A student able to spotlight could put a peer on everybody's main
 * tile without their agreement, which is a bullying surface rather than a
 * teaching one.
 */
export function maySpotlight(actor: Actor): boolean {
  return isTutor(actor);
}

/**
 * May `actor` lower somebody else's hand?
 *
 * The same rule as muting, minus the target checks: the worst a wrongly
 * allowed clear can do is make one hand disappear from a list, and the person
 * can raise it again. Kept as its own function rather than aliased to
 * `mayMute` because the two will not stay identical — a future co-tutor or
 * teaching-assistant role should be able to manage the queue long before it is
 * allowed to silence anybody.
 */
export function mayLowerHandOf(actor: Actor, target: Target): boolean {
  // An empty identity would clear "whoever the empty string resolves to",
  // which in a Map keyed by identity is a real entry.
  if (!(target.identity ?? "").trim()) return false;
  return isTutor(actor);
}

/* ------------------------------------------------------------- the stage */

/**
 * Who belongs on the main tile.
 *
 * `fallback` is decided by the caller — screen share first, then the other
 * person, then yourself — and is used whenever the spotlight is unset OR
 * points at somebody who has left. That second case is the one worth having a
 * function for: a tutor spotlights a student, the student's connection drops,
 * and the naive `peers.find(...)` returns `undefined`, which renders as a
 * black rectangle where the lesson used to be.
 */
export function spotlightStage<T extends { identity: string }>(
  spotlight: string | null,
  peers: readonly T[],
  fallback: T | null,
): T | null {
  if (spotlight) {
    const pinned = peers.find((peer) => peer.identity === spotlight);
    if (pinned) return pinned;
  }
  return fallback ?? null;
}

/**
 * Pressing the spotlight button on somebody.
 *
 * Pressing the same person again clears it, which is what makes the control a
 * toggle rather than a one-way trip that needs a second "unpin" button
 * somewhere else.
 */
export function nextSpotlight(current: string | null, pressed: string | null): string | null {
  if (!pressed) return null;
  return pressed === current ? null : pressed;
}

/** The main area's tabs. Here because the tutor's travels with the class (`useStage`). */
export const STAGE_VIEWS = ["people", "board", "maths", "paper", "iaee"] as const;
export type StageView = (typeof STAGE_VIEWS)[number];

export function isStageView(value: unknown): value is StageView {
  return (STAGE_VIEWS as readonly unknown[]).includes(value);
}

/* -------------------------------------------------------------- the wire */

export type ModerationMessage =
  | { kind: "spotlight"; target: string | null }
  | { kind: "hand.clear"; target: string }
  /** The tab the tutor is on. */
  | { kind: "stage"; view: StageView };

/** An identity is a cuid; this is generous and bounds a hostile payload. */
const MAX_TARGET = 64;

function cleanTarget(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Capped rather than refused: a long identity is far more likely to be a
  // client bug than an attack, and dropping the packet would silently stop a
  // hand clearing with nothing on screen to say why.
  return trimmed.slice(0, MAX_TARGET);
}

/**
 * Read a packet off the wire, or return null.
 *
 * Null for everything that is not exactly one of the known shapes — a
 * non-object, an array, an unknown kind, and specifically anything claiming to
 * be a mute. Never throws: one malformed packet must not take the classroom
 * down for the rest of the lesson.
 *
 * Everything the body says about its SENDER is ignored. `role`, `identity` and
 * `canModerate` in a payload are claims from a machine we do not control; the
 * sender's identity comes from LiveKit's own participant object and their
 * permissions from the token.
 */
export function parseModeration(raw: unknown): ModerationMessage | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;

  const kind = (raw as { kind?: unknown }).kind;

  if (kind === "spotlight") {
    // An absent or empty target CLEARS the spotlight rather than being
    // refused — that is how the tutor unpins somebody.
    return { kind: "spotlight", target: cleanTarget((raw as { target?: unknown }).target) };
  }

  if (kind === "hand.clear") {
    const target = cleanTarget((raw as { target?: unknown }).target);
    // A clear with no target would mean "lower somebody's hand" with nobody
    // named, so it is dropped rather than guessed at.
    if (!target) return null;
    return { kind: "hand.clear", target };
  }

  if (kind === "stage") {
    const view = (raw as { view?: unknown }).view;
    return isStageView(view) ? { kind: "stage", view } : null;
  }

  return null;
}

/** The only writer, so the wire format has one definition. */
export function encodeModeration(message: ModerationMessage): string {
  return JSON.stringify(message);
}
