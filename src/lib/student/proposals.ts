/**
 * Proposals, from the student's side of the table.
 *
 * studentplan.md §S3: "reply, decline with a reason, book a slot, *keep
 * looking*, *open to others*, *I found someone elsewhere*" — plus withdrawing
 * the request entirely. Pure: no Prisma, no `server-only`, no clock of its own.
 *
 * ## Two different rows arrive in this shape
 *
 * `StudentRequest` and `TutorProposal` exist, and
 * `src/lib/student/proposal-inbox.ts` reads them: a real proposal carries the
 * tutor's pitch, their rate, the two or three times they actually offered, and
 * the state column `src/lib/tutor/proposal-state.ts` ranks.
 *
 * `DemoRequest` is the older row — a demo the family asked for — and
 * `tutors-loader.ts` still presents those on the same page. It has one status
 * column doing the work of both vocabularies, so `proposalStateFromDemoRequest`
 * and `requestStateFromDemoRequest` map it, and `requestStateFromStatus` maps
 * the real `StudentRequest.status`. All three live here so that no surface does
 * the mapping itself and the two screens cannot disagree about one row.
 *
 * ## Why the state machine is imported, not re-written
 *
 * `src/lib/tutor/proposal-state.ts` already ranks the seven states and already
 * enforces one-wayness. Two state machines for one row is how a proposal ends
 * up declined on the tutor's screen and bookable on the student's. This file
 * imports that one and adds only what is student-specific: which of the seven
 * *verbs* a student may use right now, and the fixed list of decline reasons.
 */

import {
  type ProposalState,
  STATE_LABELS,
  isTerminal,
} from "@/lib/tutor/proposal-state";

export type { ProposalState };
export { STATE_LABELS, isTerminal };

/* ----------------------------------------------------------------- states */

/**
 * The request a proposal answers.
 *
 * Three states, because three is what the actions need to distinguish:
 * `matched` means the student booked somebody (so nobody else is bookable),
 * `closed` means the request is over either way, and only `open` accepts more.
 */
export type RequestState = "open" | "matched" | "closed";

/**
 * How the request ended. Set only when the state is `closed` or `matched`.
 *
 * `found-elsewhere` and `withdrawn` both close a request and are not the same
 * event: one is a lost deal with a competitor and one is a family whose need
 * went away. Collapsing them loses the only number that says whether IBGram is
 * losing students or simply finishing with them.
 */
export type RequestOutcome = "booked" | "found-elsewhere" | "withdrawn";

export type StudentRequest = {
  id: string;
  state: RequestState;
  outcome?: RequestOutcome | null;
  /**
   * The student has said other tutors may propose.
   *
   * Tracked, not inferred from the proposal count: "open to others" is a
   * permission the student granted, and a request with three proposals the
   * student never invited is a different thing from one they opened up.
   */
  openToOthers: boolean;
  /* Routing facets, for the lead a decline or a withdrawal raises. */
  subject?: string | null;
  curriculum?: string | null;
  city?: string | null;
  language?: string | null;
  /** Budget as a decimal string. Never a float — it lands in `Lead.value`. */
  budget?: string | null;
  currency?: string;
};

export type StudentProposal = {
  id: string;
  requestId: string;
  tutorId: string;
  tutorName: string;
  state: ProposalState;
  /**
   * When this proposal stops being answerable, or null for no deadline.
   *
   * The reason `now` is a parameter everywhere below: a proposal whose window
   * has passed must not offer a live Reply button, and whether it has passed
   * is a question about the clock, not about the row.
   */
  expiresAt?: Date | string | null;
  /** The times the tutor offered. A proposal with none of them still ahead cannot be booked. */
  slots: readonly (Date | string)[];
  /** The request this answers, so the four request-scoped verbs can be judged in one call. */
  request: StudentRequest;
};

/**
 * A real `TutorProposal` row: a `StudentProposal` plus the pitch itself.
 *
 * Separate from `StudentProposal` because the rules above do not need any of
 * it — `proposalActions` decides on state, slots and the request — and a rule
 * that can read a pitch is a rule somebody will eventually write against the
 * wording of one. The surface needs all of it, so it travels beside, not
 * inside.
 *
 * Declared in this pure module rather than in the loader so the client
 * component can import the type: a `"use client"` file may not reach a
 * `server-only` module, even for a type that compiles away.
 */
export type TutorPitch = StudentProposal & {
  pitch: string;
  /**
   * The hourly rate, as a fixed-scale string straight from `Decimal(12,2)`.
   *
   * Rendered, never parsed. This figure ends up on an invoice and a rate that
   * passes through a float arrives already wrong.
   */
  rate: string | null;
  currency: string;
  sentAt: Date | string;
  /** Stamped when the student first opened it. Null until they do. */
  viewedAt: Date | string | null;
  repliedAt: Date | string | null;
  /** The prose the tutor is shown. Set only on a declined proposal. */
  declineReason: string | null;
};

/* ---------------------------------------------------------------- actions */

/**
 * The seven verbs §S3 names.
 *
 * The first three act on this proposal. The last four act on the whole
 * request — they appear on a proposal card because that is where a student is
 * standing when they decide, but `keep-looking` on one of three proposals
 * means the same thing as on the other two.
 */
export type StudentAction =
  | "reply"
  | "decline"
  | "book"
  | "keep-looking"
  | "open-to-others"
  | "found-elsewhere"
  | "withdraw";

/** Which row the verb changes. The surface groups the buttons by this. */
export type ActionScope = "proposal" | "request";

export type ActionAvailability = {
  action: StudentAction;
  scope: ActionScope;
  allowed: boolean;
  /** One sentence, shown on the disabled control. Null when the action is allowed. */
  reason: string | null;
};

const asDate = (value: Date | string | null | undefined): Date | null => {
  if (value == null) return null;
  const at = value instanceof Date ? value : new Date(value);
  return Number.isFinite(at.getTime()) ? at : null;
};

/**
 * Has the proposal's window passed?
 *
 * `>=`, not `>`: a proposal that expires at 18:00 is expired at 18:00. The
 * other way round leaves a one-millisecond window in which a deadline that has
 * arrived has not yet arrived, and whichever of the two surfaces samples the
 * clock first wins the argument.
 */
function hasExpired(proposal: StudentProposal, now: number): boolean {
  const at = asDate(proposal.expiresAt);
  return at !== null && now >= at.getTime();
}

/** The state as the clock sees it, which is not always the state in the row. */
export function effectiveState(proposal: StudentProposal, now: number | Date): ProposalState {
  const stamp = now instanceof Date ? now.getTime() : now;
  // An expired row that still says "sent" is the normal case: nothing sweeps
  // these, and nothing should need to in order for the screen to be right.
  if (!isTerminal(proposal.state) && hasExpired(proposal, stamp)) return "expired";
  return proposal.state;
}

/**
 * The offered times still ahead, in the order the tutor offered them.
 *
 * Exported because the surface needs the same list the rules do: a real
 * `TutorProposal` offers two or three slots and accepting one means naming it,
 * so the buttons are built from this and `book` is judged on this. Two lists
 * would disagree the moment a slot passed while the page was open.
 */
export function futureSlots(proposal: StudentProposal, now: number | Date): Date[] {
  const stamp = now instanceof Date ? now.getTime() : now;
  return proposal.slots
    .map(asDate)
    .filter((at): at is Date => at !== null && at.getTime() > stamp);
  // Strictly future: a slot starting exactly now cannot be joined, and offering
  // it would send the student to a room nobody is in.
}

/** Any offered slot still in the future. A past-only proposal is not bookable. */
function hasBookableSlot(proposal: StudentProposal, now: number): boolean {
  return futureSlots(proposal, now).length > 0;
}

/**
 * What this student may do, right now.
 *
 * Always returns all seven, in a fixed order, each with a sentence for why
 * not. Returning only the legal ones would make the card re-flow as a proposal
 * ages, and a button that disappears teaches a student nothing — "You already
 * booked Priya for this request" does.
 */
export function proposalActions(
  proposal: StudentProposal,
  now: number | Date,
): ActionAvailability[] {
  const stamp = now instanceof Date ? now.getTime() : now;
  const state = effectiveState(proposal, stamp);
  const request = proposal.request;

  const dead =
    state === "declined"
      ? "You declined this proposal."
      : state === "withdrawn"
        ? `${proposal.tutorName} withdrew this proposal.`
        : state === "expired"
          ? "This proposal has expired."
          : state === "booked"
            ? "This proposal is booked."
            : null;

  const requestOver =
    request.state === "closed"
      ? request.outcome === "found-elsewhere"
        ? "You told us you found someone elsewhere."
        : "This request is closed."
      : null;

  const allow = (action: StudentAction, scope: ActionScope, reason: string | null) => ({
    action,
    scope,
    allowed: reason === null,
    reason,
  });

  return [
    // A second reply is a message, not a transition — the shared machine would
    // refuse replied -> replied, and refusing to let a student answer a
    // follow-up question would be absurd. So reply is gated on "still live".
    allow("reply", "proposal", dead),
    allow("decline", "proposal", dead),
    allow(
      "book",
      "proposal",
      dead ??
        (request.state === "matched"
          ? "You have already booked a tutor for this request."
          : requestOver) ??
        (hasBookableSlot(proposal, stamp)
          ? null
          : `None of the times ${proposal.tutorName} offered are still ahead. Reply to ask for new ones.`),
    ),

    // Request-scoped. Deliberately NOT gated on this proposal's state: a
    // student whose only proposal just expired is exactly the student who
    // needs "keep looking" and "open to others".
    allow(
      "keep-looking",
      "request",
      request.state === "matched"
        ? "You have already booked a tutor for this request."
        : requestOver,
    ),
    allow(
      "open-to-others",
      "request",
      (request.state === "matched"
        ? "You have already booked a tutor for this request."
        : requestOver) ??
        (request.openToOthers ? "Other tutors can already send you proposals." : null),
    ),
    allow(
      "found-elsewhere",
      "request",
      request.state === "matched"
        ? "You booked a tutor here, so this request is already settled."
        : requestOver,
    ),
    allow(
      "withdraw",
      "request",
      request.state === "matched"
        ? "You have a booked tutor on this request. Cancel the class instead."
        : requestOver,
    ),
  ];
}

/** Convenience for a route: is this one action legal? Same rules, no second copy of them. */
export function actionAllowed(
  proposal: StudentProposal,
  action: StudentAction,
  now: number | Date,
): ActionAvailability {
  const found = proposalActions(proposal, now).find((entry) => entry.action === action);
  // Unreachable for a well-typed caller, but a request body is not well typed.
  if (!found) {
    return { action, scope: "proposal", allowed: false, reason: "Unknown action." };
  }
  return found;
}

/* --------------------------------------------------------- decline reasons */

export type DeclineReasonCode =
  | "too-expensive"
  | "times-did-not-suit"
  | "wrong-subject-or-level"
  | "wanted-in-person"
  | "wanted-online"
  | "chose-another-tutor"
  | "no-longer-needed"
  | "something-else";

export type DeclineReason = {
  code: DeclineReasonCode;
  label: string;
  /** Shown under the label so two nearby reasons are not a coin toss. */
  hint: string;
};

/**
 * The fixed list.
 *
 * Free text is a reason nobody can count, and the whole value of a decline
 * reason is in the count: "times did not suit" appearing on a third of
 * declines is a supply problem the ops board can act on, where three hundred
 * sentences are three hundred sentences.
 *
 * `something-else` is last and carries no text box. A bucket that is honestly
 * labelled a bucket is still countable; an "Other, please specify" is how the
 * list becomes free text again one release later.
 *
 * A function rather than a bare const so no caller can `push` into the shared
 * array — the readonly type stops that at compile time, and this stops it at
 * runtime for the JavaScript that reaches here from a route handler.
 */
export function declineReasons(): readonly DeclineReason[] {
  return [
    {
      code: "too-expensive",
      label: "The rate is more than we can pay",
      hint: "We will look for someone in your budget.",
    },
    {
      code: "times-did-not-suit",
      label: "The times offered did not work",
      hint: "Tell us when you are free and we will match on that.",
    },
    {
      code: "wrong-subject-or-level",
      label: "Not the right subject or level",
      hint: "For example, HL rather than SL.",
    },
    {
      code: "wanted-in-person",
      label: "We wanted classes at home",
      hint: "This tutor teaches online.",
    },
    {
      code: "wanted-online",
      label: "We wanted classes online",
      hint: "This tutor teaches in person.",
    },
    {
      code: "chose-another-tutor",
      label: "We picked a different IBGram tutor",
      hint: "No follow-up needed.",
    },
    {
      code: "no-longer-needed",
      label: "We no longer need a tutor",
      hint: "We will close the request.",
    },
    {
      code: "something-else",
      label: "Something else",
      hint: "Operations will call you.",
    },
  ];
}

const REASON_CODES = new Set<string>(declineReasons().map((reason) => reason.code));

/** The trust boundary: a route takes this off a request body, so it is checked. */
export function isDeclineReason(code: unknown): code is DeclineReasonCode {
  return typeof code === "string" && REASON_CODES.has(code);
}

/**
 * The sentence the tutor sees.
 *
 * `src/lib/tutor/proposal-state.ts` stores `declineReason` as prose and shows
 * it to the tutor, so the code is resolved to its label here rather than
 * leaking `"wrong-subject-or-level"` onto a tutor's screen. Null for an
 * unknown code — the caller refuses the decline rather than recording a blank
 * one, which `applyTransition` also refuses.
 */
export function declineReasonLabel(code: unknown): string | null {
  if (!isDeclineReason(code)) return null;
  return declineReasons().find((reason) => reason.code === code)?.label ?? null;
}

/**
 * Which declines operations has to chase.
 *
 * `chose-another-tutor` needs nobody: the student is staying. The other
 * recoverable ones are a re-match, which is work for a human.
 */
const NO_FOLLOW_UP: ReadonlySet<DeclineReasonCode> = new Set([
  "chose-another-tutor",
  "no-longer-needed",
]);

/* ------------------------------------------------------------- ops hand-off */

/**
 * A `Lead` row, as the columns that actually exist.
 *
 * `value` is a decimal string because `Lead.value` is `Decimal?`: the caller
 * hands this straight to Prisma, which accepts a string and does not accept a
 * float without losing the end of it. Nothing here parses it.
 */
export type DemandLeadDraft = {
  sourceType: string;
  sourceId: string;
  stage: string;
  source: string;
  subject: string | null;
  curriculum: string | null;
  city: string | null;
  language: string | null;
  value: string | null;
  currency: string;
};

/**
 * The `WorkItem` that carries the reason.
 *
 * `Lead` has no column for a decline reason, and inventing one would mean a
 * migration this phase does not own. `WorkItem` does have `type`, `title`,
 * `notes` and `outcome`, and a decline genuinely *is* a work item — it has an
 * assignee, a due time and an outcome. The code goes in `outcome` so the board
 * can group by it; the label goes in `title` so a human reads a sentence.
 */
export type DemandWorkItemDraft = {
  type: string;
  title: string;
  notes: string | null;
  outcome: string;
  priority: number;
  needsHelp: boolean;
};

export type DemandHandoff = {
  lead: DemandLeadDraft;
  workItem: DemandWorkItemDraft;
};

/**
 * Turn a student's "no" into a row on the demand console.
 *
 * §S3 wants two things on that board: a decline with its reason, and "request
 * a different tutor" as a lead. Both are the same hand-off with a different
 * `sourceType`, so they are one function — the alternative is two that drift
 * until one of them forgets the routing facets and leads start arriving with
 * no subject.
 *
 * `sourceId` is the proposal or request id, and `Lead` is uniquely keyed on
 * `(sourceType, sourceId)`. That is what makes a double-tapped Decline button
 * one lead instead of two, each with its own owner, both ringing the same
 * family.
 */
export function demandHandoff(args: {
  kind: "proposal-decline" | "tutor-change-request";
  sourceId: string;
  request: StudentRequest;
  reasonCode: DeclineReasonCode;
  tutorName?: string | null;
}): DemandHandoff | null {
  const label = declineReasonLabel(args.reasonCode);
  // No label means no known reason, and a lead with no reason is the thing
  // this function exists to prevent. Refuse rather than file a blank one.
  if (!label) return null;

  const about = args.tutorName?.trim();
  const title =
    args.kind === "proposal-decline"
      ? about
        ? `Declined ${about}: ${label.toLowerCase()}`
        : `Proposal declined: ${label.toLowerCase()}`
      : `Wants a different tutor: ${label.toLowerCase()}`;

  return {
    lead: {
      sourceType: args.kind,
      sourceId: args.sourceId,
      stage: "new",
      source: `student-portal/${args.kind}`,
      subject: args.request.subject?.trim() || null,
      curriculum: args.request.curriculum?.trim() || null,
      city: args.request.city?.trim() || null,
      language: args.request.language?.trim() || null,
      value: args.request.budget?.trim() || null,
      currency: args.request.currency?.trim() || "INR",
    },
    workItem: {
      type: "followup",
      title,
      notes: args.request.subject?.trim()
        ? `${args.request.subject.trim()} · ${args.request.curriculum?.trim() ?? "curriculum not stated"}`
        : null,
      outcome: args.reasonCode,
      // 2 is the schema default. A decline that needs a re-match is more urgent
      // than one where the student is staying with another IBGram tutor.
      priority: NO_FOLLOW_UP.has(args.reasonCode) ? 3 : 1,
      needsHelp: false,
    },
  };
}

/* -------------------------------------------------- mapping onto real rows */

/**
 * `DemoRequest.status` to a proposal state.
 *
 * The one place the two vocabularies meet. `new` is `sent` and not `viewed`
 * because `DemoRequest` has no view column — claiming the family read it when
 * no row says so is exactly the fabrication §S3 cannot afford. (A real
 * `TutorProposal` does have `viewedAt`, and `proposal-inbox.ts` stamps it.)
 * Unknown strings map to `sent`, the least-committed state, rather than
 * throwing: one odd status must not 500 a page listing twenty proposals.
 */
export function proposalStateFromDemoRequest(status: string): ProposalState {
  switch (status.trim().toLowerCase()) {
    case "contacted":
      return "replied";
    case "scheduled":
    case "completed":
      return "booked";
    case "cancelled":
      return "withdrawn";
    default:
      return "sent";
  }
}

/** `DemoRequest.status` to the request's own state. Same caveats. */
export function requestStateFromDemoRequest(status: string): RequestState {
  switch (status.trim().toLowerCase()) {
    case "scheduled":
    case "completed":
      return "matched";
    case "cancelled":
      return "closed";
    default:
      return "open";
  }
}

/**
 * `StudentRequest.status` to the request's own state.
 *
 * The column holds `open | matched | closed | expired`, so three of the four
 * are the same word. `expired` collapses onto `closed` because the three verbs
 * that act on a request — keep looking, found elsewhere, withdraw — have the
 * same answer for both: there is nothing left to act on. The distinction is
 * kept in the row, where the ops board reads it; it changes no button.
 *
 * An unknown status is `closed`, NOT `open`. This is the one mapping here that
 * fails shut: a hand-edited status that defaulted to open would offer a family
 * a Book button on a request that no longer exists, and the booking would be
 * refused after the tap rather than before it.
 */
export function requestStateFromStatus(status: string): RequestState {
  switch (status.trim().toLowerCase()) {
    case "open":
      return "open";
    case "matched":
      return "matched";
    default:
      return "closed";
  }
}
