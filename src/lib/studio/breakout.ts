/**
 * Breakout rooms — the rules, with no vendor and no React in them.
 *
 * §T6: *"Breakout rooms for group classes, with a visible timer and a one-key
 * recall."* Three things in that sentence are load-bearing. The timer, because
 * a breakout with no visible end is a class that has quietly stopped being
 * taught. The one key, because a tutor who has to hunt for "bring everyone
 * back" leaves them in there. And *group* classes, because a room with two
 * people in it has nothing to break out of.
 *
 * ## The name is derived, never invented
 *
 * A breakout's room id is the parent's id with `-b<n>` on the end, and the
 * provider name comes from `providerRoomName()` exactly as the main room's
 * does — `ibgram-<parent>-b1`. There is no second naming scheme, which is what
 * makes two separate properties true at once:
 *
 *   - **A reconnect lands in the same place.** Nothing is stored to look up;
 *     the name is a function of the parent id and the group number, so a tutor
 *     whose wifi drops rejoins group 2 rather than creating a third room.
 *   - **A breakout token admits nobody to the main room.** LiveKit binds a
 *     token to one room name. `ibgram-<parent>-b1` is not `ibgram-<parent>`,
 *     so the scope rule `tokens.test.ts` already enforces covers breakouts for
 *     free — there is no new code that could weaken it.
 *
 * ## Pure
 *
 * No Prisma, no provider, no clock of its own: `now` is always a parameter.
 * The server action does the writes and the token issuing; everything that can
 * be decided without a vendor is decided here, which is why a client component
 * can import it and why the countdown is testable.
 */

/**
 * Below this, the UI does not offer breakouts.
 *
 * Three: a tutor and two students is the smallest class where splitting means
 * anything. At two people a breakout is a tutor following one student into an
 * empty side room, which is the main room with extra steps — and offering the
 * control anyway teaches the tutor to ignore it.
 */
export const MIN_PARTICIPANTS_FOR_BREAKOUTS = 3;

/**
 * Two is the fewest that is a split at all. Four is the most that can each
 * have somebody in it: the room holds five (`ROOM_SETTINGS` in `provider.ts`),
 * and the tutor is not put in a group.
 */
export const MIN_GROUPS = 2;
export const MAX_GROUPS = 4;

export const MIN_BREAKOUT_MINUTES = 1;
export const MAX_BREAKOUT_MINUTES = 30;
/** Long enough for one worked problem — the thing breakouts are actually for. */
export const DEFAULT_BREAKOUT_MINUTES = 5;

/** The `StudioEvent.kind`s this feature writes and folds back. */
export const BREAKOUT_KINDS = ["breakout.open", "breakout.assign", "breakout.recall"] as const;

/** A ceiling on the fold's input, and on the assignment map that reaches a column. */
export const BREAKOUT_EVENT_LIMIT = 200;

/**
 * The doorbell topic. The tutor rings it after opening or recalling, and the
 * frame carries nothing: it means "read the state again", and the state is the
 * event stream's, never the packet's.
 */
export const BREAKOUT_TOPIC = "breakout";

export function canOfferBreakouts(participantCount: number): boolean {
  return Number.isFinite(participantCount) && participantCount >= MIN_PARTICIPANTS_FOR_BREAKOUTS;
}

/**
 * Clamped rather than refused.
 *
 * These two arrive from a public endpoint, so they are claims — but they are
 * numbers with an obvious nearest legal value, and a silent refusal for "6
 * groups" would read to the tutor as a broken button. A string, a NaN or a
 * missing value falls back to the default rather than to zero, because zero
 * groups would open a breakout nobody is in.
 */
/**
 * "Nothing was specified", told apart from "zero was specified".
 *
 * `Number(null)` is **0**, not `NaN` — unlike `Number(undefined)`. Coercing
 * first and testing `Number.isFinite` afterwards therefore reads a missing
 * value as a real zero, which then clamps to the MINIMUM instead of falling
 * through to the DEFAULT. A form that omits the field silently became a
 * one-minute breakout.
 *
 * `""` is here for the same reason: `Number("")` is also 0, and an empty input
 * is exactly how a browser submits an untouched number field.
 */
function notGiven(raw: unknown): boolean {
  return raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "");
}

export function clampGroups(raw: unknown): number {
  if (notGiven(raw)) return MIN_GROUPS;
  const value = Math.floor(Number(raw));
  if (!Number.isFinite(value)) return MIN_GROUPS;
  return Math.min(MAX_GROUPS, Math.max(MIN_GROUPS, value));
}

export function clampMinutes(raw: unknown): number {
  if (notGiven(raw)) return DEFAULT_BREAKOUT_MINUTES;
  const value = Math.floor(Number(raw));
  if (!Number.isFinite(value)) return DEFAULT_BREAKOUT_MINUTES;
  return Math.min(MAX_BREAKOUT_MINUTES, Math.max(MIN_BREAKOUT_MINUTES, value));
}

export function isBreakoutIndex(raw: unknown): raw is number {
  return (
    typeof raw === "number" &&
    Number.isInteger(raw) &&
    raw >= 1 &&
    raw <= MAX_GROUPS
  );
}

/**
 * The studio room id of one breakout, or null if the index is not one.
 *
 * Returns null rather than throwing: the only callers are server actions, and
 * a public endpoint's refusal is a silent `return`, never an exception that
 * becomes a 500 and tells a prober that their argument was interesting.
 *
 * The provider name is `providerRoomName()` of this, applied by the caller —
 * the single existing naming scheme, used once, with no vendor import here.
 */
export function breakoutRoomId(parentRoomId: string, index: number): string | null {
  if (!parentRoomId || !isBreakoutIndex(index)) return null;
  return `${parentRoomId}-b${index}`;
}

/**
 * Who goes where. Round robin, in the order given.
 *
 * Deterministic on purpose: the same roster and the same group count produce
 * the same split every time, so a tutor who reopens breakouts after a
 * disconnect gets the groups they had rather than a reshuffle — and a test can
 * assert the split instead of its shape.
 *
 * Round robin rather than consecutive chunks because an uneven class should
 * end up 2/2/1 rather than 2/2 and a group of one.
 */
export function planAssignments(
  userIds: readonly string[],
  groups: number,
): Map<string, number> {
  const count = clampGroups(groups);
  const out = new Map<string, number>();
  let seat = 0;
  for (const userId of userIds) {
    if (!userId || out.has(userId)) continue;
    out.set(userId, (seat % count) + 1);
    seat += 1;
  }
  return out;
}

export function breakoutEndsAt(openedAt: Date, minutes: number): Date {
  return new Date(openedAt.getTime() + clampMinutes(minutes) * 60_000);
}

/** Never negative: a countdown that goes past zero reads as a stopwatch. */
export function remainingSeconds(endsAt: Date | null, now: Date): number {
  if (!endsAt) return 0;
  return Math.max(0, Math.ceil((endsAt.getTime() - now.getTime()) / 1000));
}

/** `m:ss`, because that is how a tutor reads a timer at a glance. */
export function formatRemaining(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  return `${minutes}:${String(safe % 60).padStart(2, "0")}`;
}

export type BreakoutEventLike = { kind: string; payload: unknown; at: Date };

export type BreakoutState = {
  open: boolean;
  groups: number;
  endsAt: Date | null;
  /** userId → group number. Empty when nothing is open. */
  assignments: ReadonlyMap<string, number>;
};

export const BREAKOUTS_CLOSED: BreakoutState = {
  open: false,
  groups: 0,
  endsAt: null,
  assignments: new Map(),
};

/**
 * What the room's breakout state is now, folded from the event stream.
 *
 * A fold rather than a column, for the same reason `channel.ts` folds raised
 * hands: a reconnecting client rebuilds the truth from the record instead of
 * inheriting whatever its last render showed, and there is no second place the
 * state can be wrong.
 *
 * Events must be oldest first.
 *
 * **An expired breakout is closed, even with no recall event.** The timer is
 * the ceiling, not a label. If the tutor's tab dies mid-breakout, the recall
 * that would have been written never is — and without this line the students
 * stay in a side room, unsupervised, until the room itself times out. That is
 * the one failure here with a child on the other end of it.
 */
export function foldBreakouts(
  events: readonly BreakoutEventLike[],
  now: Date,
): BreakoutState {
  let open = false;
  let groups = 0;
  let endsAt: Date | null = null;
  let assignments = new Map<string, number>();

  for (const event of events) {
    if (event.kind === "breakout.open") {
      const opened = readOpen(event.payload);
      if (!opened) continue;
      open = true;
      groups = opened.groups;
      endsAt = opened.endsAt;
      // A fresh opening starts from an empty split: carrying the last one over
      // would put somebody in a group the tutor did not just make.
      assignments = new Map();
    } else if (event.kind === "breakout.assign") {
      if (!open) continue;
      for (const [userId, index] of readAssignments(event.payload)) {
        if (index <= groups) assignments.set(userId, index);
      }
    } else if (event.kind === "breakout.recall") {
      open = false;
      groups = 0;
      endsAt = null;
      assignments = new Map();
    }
  }

  if (!open || !endsAt || endsAt.getTime() <= now.getTime()) return BREAKOUTS_CLOSED;
  return { open, groups, endsAt, assignments };
}

/** `payload` is `Json`, so every field is a claim. */
function readOpen(payload: unknown): { groups: number; endsAt: Date } | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const groups = clampGroups(record.groups);
  const endsAt = typeof record.endsAt === "string" ? new Date(record.endsAt) : null;
  if (!endsAt || Number.isNaN(endsAt.getTime())) return null;
  return { groups, endsAt };
}

function readAssignments(payload: unknown): Array<[string, number]> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const map = (payload as Record<string, unknown>).assignments;
  if (!map || typeof map !== "object" || Array.isArray(map)) return [];
  const out: Array<[string, number]> = [];
  for (const [userId, value] of Object.entries(map as Record<string, unknown>)) {
    if (out.length >= BREAKOUT_EVENT_LIMIT) break;
    const index = Math.floor(Number(value));
    if (!userId || !isBreakoutIndex(index)) continue;
    out.push([userId, index]);
  }
  return out;
}

/**
 * The state as one participant is allowed to see it.
 *
 * A student is told their own group and nothing else. The full split is the
 * tutor's view of the class, and handing it to every client would publish who
 * was put with whom — which is a thing a parent asks about afterwards and a
 * thing the student should hear from their tutor, not from a network tab.
 */
export type BreakoutView = {
  open: boolean;
  groups: number;
  /** ISO, so it survives the server-action boundary. */
  endsAt: string | null;
  /** This caller's group, or null if they were not assigned one. */
  mine: number | null;
  /** The whole split, tutor only. Empty for everybody else. */
  assignments: Array<[string, number]>;
};

export function viewFor(
  state: BreakoutState,
  userId: string,
  role: string,
): BreakoutView {
  return {
    open: state.open,
    groups: state.groups,
    endsAt: state.endsAt ? state.endsAt.toISOString() : null,
    mine: state.assignments.get(userId) ?? null,
    assignments: role === "tutor" ? [...state.assignments.entries()] : [],
  };
}
