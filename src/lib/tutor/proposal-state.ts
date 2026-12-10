/**
 * What a proposal may do next, and what it may never do again.
 *
 * Pure. No Prisma, no `server-only`, no clock of its own — `at` is always a
 * parameter, so a transition recorded at 14:59 and the same transition replayed
 * in a test carry the same time.
 *
 * ## Why transitions are one-way
 *
 * A proposal is a conversation with a family, and the family's side of it has
 * already happened by the time a state changes. "Declined" means somebody read
 * the pitch and said no. Moving back to "viewed" would erase that, and the
 * decline reason — the only thing in this whole flow that tells a tutor how to
 * pitch better — would go with it.
 *
 * So movement is ranked, not merely tabulated: a state may only move to a
 * higher rank, and the four terminal states move nowhere. A transition table
 * alone is one careless edit away from a cycle; a rank cannot express one.
 *
 * ## Why a declined proposal cannot be re-sent to the same request
 *
 * Without the rule, "declined" is advisory and a tutor can re-send until the
 * family stops answering. One family, one tutor, one answer. A withdrawn or
 * expired proposal is a different matter — nobody said no — so those may be
 * sent again, which is the only asymmetry in the file and is deliberate.
 */

import { parseRate } from "@/lib/money/rate";

export type ProposalState =
  | "sent"
  | "viewed"
  | "replied"
  | "booked"
  | "declined"
  | "withdrawn"
  | "expired";

/**
 * How far along each state is.
 *
 * The four endings share the top rank because they are alternatives to each
 * other, not stages: nothing follows any of them. Equal rank plus the
 * strictly-greater test below is what makes "declined to booked" impossible
 * without listing it anywhere.
 */
export const STATE_RANK: Record<ProposalState, number> = {
  sent: 0,
  viewed: 1,
  replied: 2,
  booked: 3,
  declined: 3,
  withdrawn: 3,
  expired: 3,
};

export const TERMINAL_STATES = ["booked", "declined", "withdrawn", "expired"] as const;

export type TerminalState = (typeof TERMINAL_STATES)[number];

export const isTerminal = (state: ProposalState): state is TerminalState =>
  (TERMINAL_STATES as readonly ProposalState[]).includes(state);

export const STATE_LABELS: Record<ProposalState, string> = {
  sent: "Sent",
  viewed: "Viewed",
  replied: "Replied",
  booked: "Booked",
  declined: "Declined",
  withdrawn: "Withdrawn",
  expired: "Expired",
};

/**
 * A pitch shorter than this is not a pitch.
 *
 * Roughly two sentences. Exported so it is tunable without editing the rules.
 */
export const MIN_PITCH_CHARS = 80;

/**
 * How many slots a proposal offers.
 *
 * Two is the minimum that is actually a choice. More than three turns a
 * decision into a timetable negotiation, and the plan's own wording is "two or
 * three slots from real availability".
 */
export const SLOT_RANGE = { min: 2, max: 3 } as const;

export type Proposal = {
  id: string;
  requestId: string;
  tutorId: string;
  state: ProposalState;
  /** Set when, and only when, the state is `declined`. */
  declineReason?: string | null;
  /** Every state this proposal has been in, oldest first. The audit of one-wayness. */
  history: ReadonlyArray<{ state: ProposalState; at: Date }>;
};

export type TransitionResult =
  | { ok: true; proposal: Proposal }
  | { ok: false; reason: string };

export type Allowed = { ok: true } | { ok: false; reason: string };

/**
 * May this proposal move from `from` to `to`?
 *
 * Separate from `applyTransition` so a surface can disable a button rather than
 * offering an action that will be refused — a control that fails after the tap
 * costs the tutor the tap and the read of the error.
 */
export function canTransition(from: ProposalState, to: ProposalState): Allowed {
  if (to === "sent") {
    return {
      ok: false,
      reason: "A proposal is sent once, when it is created. Send a new one instead.",
    };
  }
  if (isTerminal(from)) {
    return {
      ok: false,
      reason: `This proposal is ${STATE_LABELS[from].toLowerCase()} and cannot change.`,
    };
  }
  if (STATE_RANK[to] <= STATE_RANK[from]) {
    return {
      ok: false,
      reason: `A proposal only moves forward. It cannot go from ${STATE_LABELS[from].toLowerCase()} back to ${STATE_LABELS[to].toLowerCase()}.`,
    };
  }
  return { ok: true };
}

/**
 * Move a proposal, or say why not.
 *
 * Returns a new object; the input is never mutated. The caller writes the
 * result or writes nothing, which means a refused transition cannot leave half
 * a change behind.
 */
export function applyTransition(
  proposal: Proposal,
  to: ProposalState,
  options: { at: Date; reason?: string | null },
): TransitionResult {
  const allowed = canTransition(proposal.state, to);
  if (!allowed.ok) return allowed;

  const reason = options.reason?.trim() ?? "";

  /**
   * A decline without a reason is a number nobody can act on. Visible decline
   * reasons are the whole point of showing a tutor their declined proposals —
   * without one the screen says "no" seven times and teaches nothing.
   */
  if (to === "declined" && !reason) {
    return { ok: false, reason: "A decline needs a reason — the tutor sees it and learns from it." };
  }

  return {
    ok: true,
    proposal: {
      ...proposal,
      state: to,
      declineReason: to === "declined" ? reason : null,
      history: [...proposal.history, { state: to, at: options.at }],
    },
  };
}

/**
 * May this tutor send a proposal to this request at all?
 *
 * `history` is every proposal that already exists between any tutor and this
 * request; the function picks out this tutor's own. Passing the unfiltered list
 * is deliberate — a caller that had to filter first is a caller that can filter
 * wrongly and get a second proposal past the check.
 */
export function canSendProposal(args: {
  tutorId: string;
  requestId: string;
  existing: readonly Proposal[];
}): Allowed {
  const mine = args.existing.filter(
    (p) => p.tutorId === args.tutorId && p.requestId === args.requestId,
  );

  if (mine.some((p) => p.state === "declined")) {
    return {
      ok: false,
      reason: "This family has already declined a proposal from you for this request.",
    };
  }
  if (mine.some((p) => p.state === "booked")) {
    return { ok: false, reason: "You are already booked for this request." };
  }
  if (mine.some((p) => !isTerminal(p.state))) {
    return { ok: false, reason: "You already have a proposal with this family for this request." };
  }

  // Withdrawn or expired only: nobody said no, so sending again is fair.
  return { ok: true };
}

export type ProposalDraft = {
  pitch: string;
  /**
   * The rate, as a string.
   *
   * A string, not a number, for the reason the whole money layer exists: this
   * figure ends up on an invoice, and a rate that arrives as a float arrives
   * already wrong. It is checked for presence here and converted by
   * `src/lib/money/decimal.ts` at the boundary that stores it. Nothing in this
   * file parses it.
   */
  rate: string | null;
  slots: readonly Date[];
};

/**
 * Is a draft sendable?
 *
 * Mirrors `policyProblem` in `src/lib/sessions/cancellation.ts`: one sentence
 * or null, so the form shows the real complaint. Every message is written out
 * in full — the bundled Zod renders "Invalid input" for any rule without one,
 * and a form that says "Invalid input" three times tells a tutor nothing.
 */
export function draftProblem(draft: ProposalDraft): string | null {
  const pitch = draft.pitch.trim();
  if (pitch.length < MIN_PITCH_CHARS) {
    return `Write a little more — at least ${MIN_PITCH_CHARS} characters, so the family knows how you would teach this.`;
  }
  // The money rule every rate obeys (`parseRate`): positive, at most two
  // decimals, under the ceiling. Checked here so a bad figure is a sentence,
  // never a Postgres cast error on the INSERT.
  const rate = parseRate(draft.rate);
  if (!rate.ok) return rate.error;
  if (rate.value === null) return "Add the hourly rate you are proposing.";
  if (draft.slots.length < SLOT_RANGE.min) {
    return `Offer at least ${SLOT_RANGE.min} times, so the family has a choice.`;
  }
  if (draft.slots.length > SLOT_RANGE.max) {
    return `Offer no more than ${SLOT_RANGE.max} times — a long list is harder to answer than a short one.`;
  }
  const stamps = draft.slots.map((slot) => slot.getTime());
  if (stamps.some((time) => !Number.isFinite(time))) {
    return "One of the times you offered is not a real date. Pick it again.";
  }
  if (new Set(stamps).size !== stamps.length) {
    return "You have offered the same time twice. Pick a different one.";
  }
  return null;
}
