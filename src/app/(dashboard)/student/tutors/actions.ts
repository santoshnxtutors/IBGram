"use server";

/**
 * The writes behind the tutors page (studentplan.md §S3): a proposal's reply
 * set, a request for a different tutor, and booking a demo.
 *
 * `proposals.ts` already owns which verbs are legal and why, `demandHandoff()`
 * owns what reaches the demand console, and `checkBooking()` owns whether a
 * time is free — so this file is the seam between them and Prisma, and decides
 * nothing they already decide.
 *
 * ## Everything here is re-checked
 *
 * A `"use server"` export is a public POST endpoint: the arguments are a claim
 * from a browser, not a fact. So the proposal is re-read with the session's own
 * id in the `where` (never an id from the argument), and the verb is re-tested
 * with `actionAllowed()` against the row as the database holds it. The buttons
 * on the page are a convenience; this is the gate.
 *
 * ## Two kinds of row, two entry points
 *
 * `answerTutorProposal` answers a real `TutorProposal`: it has its own state
 * column, its own `viewedAt`/`repliedAt`/`closedAt` and its own
 * `declineReason`, so each answer is a recorded transition and nothing has to
 * be approximated.
 *
 * `respondToProposal` answers a `DemoRequest` — the older row, which
 * `tutors-loader.ts` still presents as a proposal on the same page. It has one
 * status column and no "open to others" and no outcome, so:
 *
 *   - the three verbs that CLOSE a request write `status = "cancelled"`, which
 *     is real, and
 *   - the distinction between them — declined, found elsewhere, withdrawn,
 *     keep looking, open to others — is recorded on a `WorkItem`, which is a
 *     real ops table with a `type`, a `title` and an `outcome`.
 *
 * No button does nothing. None of them claims to have stored something the
 * schema cannot hold: a verb with no column of its own reaches a human instead,
 * which is what the button promised in the first place.
 */

import { revalidatePath } from "next/cache";

import { columnReady } from "@/lib/admin/schema-ready";
import { getStudentUser } from "@/lib/student/viewer";
import { minorConsentFor } from "@/lib/booking/checkout-loader";
import { blockRefusal } from "@/lib/chat/safety";
import { MESSAGE_MAX, openConversation, postMessage } from "@/lib/chat/service";
import { prisma } from "@/lib/db";
import { ingestLead } from "@/lib/leads/ingest";
import { notifyUsers } from "@/lib/notify/user";
import type { SessionWindow } from "@/lib/sessions/conflicts";
import { demoConsentStep } from "@/lib/student/demo-consent";
import { bookedBetween, openHoursBetween } from "@/lib/student/open-hours";
import {
  GUARDIAN_CAP_MESSAGE,
  emailGuardianLink,
  guardianCapReached,
  recordGuardianRequest,
  requestGuardianConsent,
} from "@/lib/student/guardian-consent";
import {
  PITCH_SELECT,
  isProposalState,
  shapePitch,
  type PitchRow,
} from "@/lib/student/proposal-inbox";
import {
  actionAllowed,
  declineReasonLabel,
  demandHandoff,
  futureSlots,
  isDeclineReason,
  proposalStateFromDemoRequest,
  requestStateFromDemoRequest,
  type DeclineReasonCode,
  type StudentAction,
  type StudentProposal,
  type TutorPitch,
} from "@/lib/student/proposals";
import { DEMO_MINUTES, announceDemo, attachDemoSession, studioPath } from "@/lib/studio/demo-booking";
import { checkBooking, type BookingProblem } from "@/lib/tutor/availability";
import { applyTransition, type Proposal } from "@/lib/tutor/proposal-state";
import {
  MatchError,
  maskRequest,
  unmaskRequest,
  type Acceptance,
  type RequestUrgency,
  type StudentContact,
  type TeachingMode,
  type UnmaskedRequest,
} from "@/lib/tutor/request-matching";

const PATH = "/student/tutors";

/** The verbs this file can carry out, and whether each one needs a reason. */
const NEEDS_REASON: Record<string, boolean> = {
  decline: true,
  "keep-looking": true,
  "found-elsewhere": true,
  "open-to-others": false,
  withdraw: false,
};

/** The verbs that end the request. `reply` and `book` are not writes — see the page. */
const CLOSES_REQUEST = new Set<StudentAction>(["decline", "found-elsewhere", "withdraw"]);

/** The line on the ops board, for the verbs `demandHandoff` does not title. */
const WORK_TITLE: Record<string, (tutor: string) => string> = {
  "keep-looking": () => "Keep looking: student wants another match",
  "open-to-others": () => "Open this request to other tutors",
  "found-elsewhere": (tutor) => `Found a tutor elsewhere (was ${tutor})`,
  withdraw: () => "Student withdrew the request",
  decline: (tutor) => `Declined ${tutor}`,
};

/** What the student is told. Plain, and specific about what happens next. */
const DONE: Record<string, (tutor: string, reason: string | null) => string> = {
  decline: (tutor, reason) =>
    reason
      ? `Thank you — we have told the team you declined ${tutor}: ${reason.toLowerCase()}.`
      : `We have told the team you declined ${tutor}.`,
  "keep-looking": () => "We are looking for another tutor for you. Someone will be in touch.",
  "open-to-others": () => "Other tutors can now send you a proposal.",
  "found-elsewhere": () => "Thanks for telling us. We have closed the request.",
  withdraw: () => "The request is withdrawn.",
};

export type ProposalReply = { ok: boolean; message: string };

/** The `WorkItem` fields `demandHandoff` hands over, plus what it points at. */
type WorkDraft = {
  type: string;
  title: string;
  notes: string | null;
  outcome: string;
  priority: number;
  needsHelp: boolean;
};

/**
 * File one work item, once.
 *
 * `ingestLead` is idempotent on `(sourceType, sourceId)` so a double-tapped
 * button is one lead; `WorkItem` has no unique key to match, so the same guard
 * has to be written. Without it a student tapping "Keep looking" twice puts two
 * identical jobs on the board with two owners, both ringing the same family —
 * which is the exact failure the lead's uniqueness exists to prevent.
 */
async function fileWorkItem(
  draft: WorkDraft,
  about: { subjectType: string; subjectId: string; leadId: string | null },
): Promise<void> {
  const existing = await prisma.workItem.findFirst({
    where: {
      subjectType: about.subjectType,
      subjectId: about.subjectId,
      outcome: draft.outcome,
      status: "open",
    },
    select: { id: true },
  });
  if (existing) return;

  await prisma.workItem.create({
    data: {
      type: draft.type,
      title: draft.title,
      notes: draft.notes,
      outcome: draft.outcome,
      priority: draft.priority,
      needsHelp: draft.needsHelp,
      subjectType: about.subjectType,
      subjectId: about.subjectId,
      leadId: about.leadId,
    },
  });
}

/**
 * Answer one proposal.
 *
 * Returns a sentence either way rather than throwing: this runs from a button
 * on a page a worried parent is already looking at, and an unhandled rejection
 * there is a blank screen instead of "we could not record that".
 */
export async function respondToProposal(input: {
  proposalId: string;
  action: StudentAction;
  reasonCode?: string | null;
}): Promise<ProposalReply> {
  const user = await getStudentUser();
  if (!user?.id) return { ok: false, message: "Please sign in again." };

  const action = input.action;
  if (!(action in NEEDS_REASON)) {
    return { ok: false, message: "That is not something this page can do." };
  }

  const reasonCode = input.reasonCode ?? null;
  if (NEEDS_REASON[action] && !isDeclineReason(reasonCode)) {
    // The fixed list is the whole value of a reason — see `declineReasons()`.
    // An unknown code is refused rather than filed as a blank one.
    return { ok: false, message: "Please choose a reason from the list." };
  }

  try {
    // Scoped to the signed-in student. An id from the argument can name any
    // row in the table; this `where` is what stops it naming somebody else's.
    const row = await prisma.demoRequest.findFirst({
      where: { id: input.proposalId, studentId: user.id },
      select: {
        id: true,
        tutorId: true,
        subject: true,
        status: true,
        preferredAt: true,
        tutor: { select: { displayName: true } },
      },
    });
    if (!row) return { ok: false, message: "We could not find that request." };

    const proposal: StudentProposal = {
      id: row.id,
      requestId: row.id,
      tutorId: row.tutorId,
      tutorName: row.tutor.displayName,
      state: proposalStateFromDemoRequest(row.status),
      expiresAt: null,
      slots: [row.preferredAt],
      request: {
        id: row.id,
        state: requestStateFromDemoRequest(row.status),
        openToOthers: false,
        subject: row.subject,
        curriculum: null,
        city: null,
        language: null,
        budget: null,
      },
    };

    const verdict = actionAllowed(proposal, action, new Date());
    if (!verdict.allowed) return { ok: false, message: verdict.reason ?? "That is no longer possible." };

    if (CLOSES_REQUEST.has(action)) {
      await prisma.demoRequest.update({ where: { id: row.id }, data: { status: "cancelled" } });
    }

    /**
     * The lead, for the two hand-offs `demandHandoff` models.
     *
     * A decline and a "find me somebody else" are both a family still looking,
     * which is a lead somebody has to work. Found-elsewhere and withdraw are
     * not: filing a new lead to chase a family that has just left is how an ops
     * board fills with calls nobody should make. They get the work item only.
     */
    const handoff =
      isDeclineReason(reasonCode) && (action === "decline" || action === "keep-looking")
        ? demandHandoff({
            kind: action === "decline" ? "proposal-decline" : "tutor-change-request",
            sourceId: row.id,
            request: proposal.request,
            reasonCode,
            tutorName: row.tutor.displayName,
          })
        : null;

    // Idempotent on (sourceType, sourceId), so a double-tapped button is one
    // lead and not two owners ringing the same family.
    const lead = handoff
      ? await ingestLead({
          sourceType: handoff.lead.sourceType,
          sourceId: handoff.lead.sourceId,
          source: handoff.lead.source,
          subject: handoff.lead.subject,
          curriculum: handoff.lead.curriculum,
          city: handoff.lead.city,
          language: handoff.lead.language,
          // `Lead.value` is an expected value and `DemoRequest` has no budget
          // column, so there is nothing to send. Null, never 0 — see the model.
          value: null,
          currency: handoff.lead.currency,
        })
      : null;

    const reasonLabel = declineReasonLabel(reasonCode);
    const work = handoff?.workItem ?? {
      type: "followup",
      title: WORK_TITLE[action](row.tutor.displayName),
      notes: row.subject,
      outcome: action,
      priority: action === "found-elsewhere" ? 1 : 2,
      needsHelp: false,
    };

    await fileWorkItem(work, {
      subjectType: "DemoRequest",
      subjectId: row.id,
      leadId: lead?.leadId ?? null,
    });

    revalidatePath(PATH);
    return { ok: true, message: DONE[action](row.tutor.displayName, reasonLabel) };
  } catch {
    /**
     * Swallowed, like `logSearch` and `ingestLead`, and for the same reason in
     * reverse: the student is told plainly that it did not go through, which is
     * the one outcome they can act on. A thrown error here replaces a page a
     * parent is mid-decision on with a stack trace.
     */
    return { ok: false, message: "We could not record that. Please try again, or message the team." };
  }
}

/**
 * "Request a change" on a tutor you already work with.
 *
 * §S3: *"Request a different tutor — one click into the admin demand console
 * as a lead with a reason."* The same hand-off as a decline, with no proposal
 * to close, so it is a separate function rather than a sixth verb — nothing
 * about it is a transition on a `DemoRequest`.
 */
export async function requestATutorChange(input: {
  tutorId: string;
  subject?: string | null;
  reasonCode?: string | null;
}): Promise<ProposalReply> {
  const user = await getStudentUser();
  if (!user?.id) return { ok: false, message: "Please sign in again." };

  const reasonCode = input.reasonCode ?? null;
  if (!isDeclineReason(reasonCode)) return { ok: false, message: "Please choose a reason from the list." };
  const tutorId = typeof input.tutorId === "string" ? input.tutorId.trim().slice(0, 40) : "";
  if (!tutorId) return { ok: false, message: "We could not find that tutor." };
  // Bounded: it becomes a lead's subject and a work item's notes.
  const subject = typeof input.subject === "string" ? input.subject.trim().slice(0, 160) || null : null;

  try {
    // Only a tutor this student actually has — a class or a package with them.
    // Any other id would file a "change my tutor" lead about a stranger.
    const tutor = await prisma.tutor.findFirst({
      where: {
        id: tutorId,
        deletedAt: null,
        OR: [
          { teachingSessions: { some: { studentId: user.id } } },
          { tuitionPackages: { some: { studentId: user.id } } },
        ],
      },
      select: { id: true, displayName: true },
    });
    if (!tutor) return { ok: false, message: "We could not find that tutor among yours." };

    const handoff = demandHandoff({
      kind: "tutor-change-request",
      // Keyed on the student AND the tutor: a family may want a change of
      // Physics tutor and be perfectly happy with their Maths one, and a lead
      // keyed on the student alone would collapse those into one.
      sourceId: `${user.id}:${tutor.id}`,
      request: {
        id: `${user.id}:${tutor.id}`,
        state: "open",
        openToOthers: false,
        subject,
        curriculum: null,
        city: null,
        language: null,
        budget: null,
      },
      reasonCode,
      tutorName: tutor.displayName,
    });
    if (!handoff) return { ok: false, message: "Please choose a reason from the list." };

    const lead = await ingestLead({
      sourceType: handoff.lead.sourceType,
      sourceId: handoff.lead.sourceId,
      source: handoff.lead.source,
      subject: handoff.lead.subject,
      curriculum: handoff.lead.curriculum,
      city: handoff.lead.city,
      language: handoff.lead.language,
      value: null,
      currency: handoff.lead.currency,
    });

    await fileWorkItem(handoff.workItem, {
      subjectType: "Tutor",
      subjectId: tutor.id,
      leadId: lead.leadId,
    });

    revalidatePath(PATH);
    return {
      ok: true,
      message: `We have asked the team to find you a different tutor. Your classes with ${tutor.displayName} are unchanged until you say otherwise.`,
    };
  } catch {
    return { ok: false, message: "We could not record that. Please try again, or message the team." };
  }
}

/* ------------------------------------------------- a real TutorProposal */

/** The three answers a family can give a pitch. All three are transitions. */
export type ProposalAnswer = "book" | "reply" | "decline";

/**
 * The two enums `StudentRequest` carries as text.
 *
 * Checked rather than cast. The migration's CHECK constraints mean a row can
 * only hold one of these, so a value outside the set is a hand-edited row — and
 * the answer to one of those is to refuse, not to coerce it to "online" and
 * tell a tutor the family wants something they did not ask for.
 */
const MODES: ReadonlySet<string> = new Set<TeachingMode>(["online", "home", "hybrid"]);
const URGENCIES: ReadonlySet<string> = new Set<RequestUrgency>(["immediate", "this-week", "flexible"]);

/**
 * The pitch as the state machine wants it.
 *
 * `history` is empty rather than rebuilt from the stamps: `canTransition`
 * decides on `state` alone, and the history this would append to is never
 * written back — `t2-data.ts` rebuilds it from the columns for the tutor's
 * screen, which is the one place it is read.
 */
const asRule = (pitch: TutorPitch): Proposal => ({
  id: pitch.id,
  requestId: pitch.requestId,
  tutorId: pitch.tutorId,
  state: pitch.state,
  history: [],
});

/**
 * Answer one pitch: book a time, reply, or decline with a reason.
 *
 * One function, because there is one decision and one gate. The verb is
 * re-tested with `actionAllowed` against the row as the database holds it, the
 * move is made by `applyTransition` — the same ranks the tutor's own screen
 * obeys — and only then is anything written. The buttons on the page are a
 * convenience; this is the gate.
 */
export async function answerTutorProposal(input: {
  proposalId: string;
  answer: ProposalAnswer;
  /** The offered time being accepted, as an ISO string. `book` only. */
  slot?: string | null;
  /** One of `declineReasons()`. `decline` only. */
  reasonCode?: string | null;
  /** What the tutor will read as a message. `reply` only. */
  message?: string | null;
}): Promise<ProposalReply> {
  const user = await getStudentUser();
  if (!user?.id) return { ok: false, message: "Please sign in again." };

  const answer = input.answer;
  if (answer !== "book" && answer !== "reply" && answer !== "decline") {
    return { ok: false, message: "That is not something this page can do." };
  }

  const reasonCode = input.reasonCode ?? null;
  if (answer === "decline" && !isDeclineReason(reasonCode)) {
    // The fixed list is the whole value of a reason — see `declineReasons()`.
    return { ok: false, message: "Please choose a reason from the list." };
  }

  const body = (input.message ?? "").trim().slice(0, MESSAGE_MAX);
  if (answer === "reply" && !body) {
    return { ok: false, message: "Write a line or two — the tutor reads this as a message." };
  }

  try {
    /**
     * Scoped through the request, which is the only route to one of these rows.
     * `TutorProposal` has no student column: it is reachable only via a
     * `StudentRequest` the signed-in student owns, so an id from the argument
     * cannot name somebody else's proposal. A row belonging to another family
     * is reported as missing, never as forbidden.
     */
    const row = (await prisma.tutorProposal.findFirst({
      where: { id: input.proposalId, request: { studentId: user.id } },
      select: PITCH_SELECT,
      // `PitchRow` describes `rate` as "something with a toString", because the
      // one thing that must never happen to it is a parse. Prisma's own
      // `Decimal` satisfies that; the cast is the seam between the two.
    })) as unknown as PitchRow | null;

    // An unknown state is treated as missing rather than defaulted: a row that
    // defaulted to "sent" would let a family re-answer a closed proposal.
    if (!row || !isProposalState(row.state)) {
      return { ok: false, message: "We could not find that proposal." };
    }

    const pitch = shapePitch(row);
    const now = new Date();

    const verdict = actionAllowed(pitch, answer, now);
    if (!verdict.allowed) {
      return { ok: false, message: verdict.reason ?? "That is no longer possible." };
    }

    let reply: ProposalReply;
    if (answer === "reply") reply = await replyToPitch(pitch, row, user.id, body, now);
    else if (answer === "decline") {
      // Narrowed above; repeated for the type, not for the rule.
      reply = isDeclineReason(reasonCode)
        ? await declinePitch(pitch, reasonCode, now)
        : { ok: false, message: "Please choose a reason from the list." };
    } else reply = await bookPitch(pitch, row, user, input.slot ?? null, now);

    if (reply.ok) await tellTutorProposalAnswered(pitch.id, row.tutor.userId, answer);
    return reply;
  } catch {
    // Swallowed for the reason the function above documents: this runs from a
    // button a parent is mid-decision on, and a thrown server action reaches
    // the browser as an opaque digest.
    return { ok: false, message: "We could not record that. Please try again, or message the team." };
  }
}

const PROPOSAL_ANSWER_TITLE: Record<ProposalAnswer, string> = {
  book: "A family accepted your proposal and booked a time",
  decline: "A family declined your proposal",
  reply: "A family replied to your proposal",
};

/** In-app notice to the tutor who sent the pitch. Never throws. */
async function tellTutorProposalAnswered(
  proposalId: string,
  tutorUserId: string | null | undefined,
  answer: ProposalAnswer,
): Promise<void> {
  await notifyUsers(
    {
      kind: answer === "book" ? "proposal.booked" : answer === "decline" ? "proposal.declined" : "proposal.replied",
      title: PROPOSAL_ANSWER_TITLE[answer],
      body: null,
      href: "/tutor/proposals",
      priority: "normal",
      subjectType: "TutorProposal",
      subjectId: proposalId,
    },
    [tutorUserId],
  );
}

/**
 * Decline, with the reason the tutor will read.
 *
 * The request stays OPEN. Declining one tutor is not giving up on the subject,
 * and `canSendProposal` already stops that tutor pitching again, so leaving the
 * request open is what lets somebody else reach this family.
 */
async function declinePitch(
  pitch: TutorPitch,
  reasonCode: DeclineReasonCode,
  now: Date,
): Promise<ProposalReply> {
  const label = declineReasonLabel(reasonCode);
  if (!label) return { ok: false, message: "Please choose a reason from the list." };

  const moved = applyTransition(
    asRule(pitch),
    "declined",
    // The LABEL, not the code: `proposal-state.ts` stores this column as prose
    // and shows it to the tutor, and "wrong-subject-or-level" on a tutor's
    // screen teaches nobody anything.
    { at: now, reason: label },
  );
  if (!moved.ok) return { ok: false, message: moved.reason };

  await prisma.tutorProposal.update({
    where: { id: pitch.id },
    data: { state: "declined", declineReason: moved.proposal.declineReason, closedAt: now },
  });

  // The ops hand-off, exactly as a demo-request decline files it — one lead,
  // idempotent on (sourceType, sourceId), and one work item carrying the code
  // so the board can group by it.
  const handoff = demandHandoff({
    kind: "proposal-decline",
    sourceId: pitch.id,
    request: pitch.request,
    reasonCode,
    tutorName: pitch.tutorName,
  });

  if (handoff) {
    const lead = await ingestLead({
      sourceType: handoff.lead.sourceType,
      sourceId: handoff.lead.sourceId,
      source: handoff.lead.source,
      subject: handoff.lead.subject,
      curriculum: handoff.lead.curriculum,
      city: handoff.lead.city,
      language: handoff.lead.language,
      // Null, never a band: see `shapePitch`.
      value: null,
      currency: handoff.lead.currency,
    });
    await fileWorkItem(handoff.workItem, {
      subjectType: "TutorProposal",
      subjectId: pitch.id,
      leadId: lead.leadId,
    });
  }

  revalidatePath(PATH);
  return {
    ok: true,
    message: `Declined. ${pitch.tutorName} is told why, and we are still looking for the right tutor.`,
  };
}

/**
 * Reply — a real message, then the stamp.
 *
 * In that order, deliberately. `repliedAt` is what the tutor's screen prints as
 * "replied 2 hours ago", so stamping it before the message is sent would tell a
 * tutor to go and read something that is not there. `postMessage` opens no
 * thread of its own, which is why `openConversation` runs first; both are the
 * tested chat path, including the email it sends.
 */
async function replyToPitch(
  pitch: TutorPitch,
  row: PitchRow,
  studentUserId: string,
  body: string,
  now: Date,
): Promise<ProposalReply> {
  const moved = applyTransition(asRule(pitch), "replied", { at: now });
  // A proposal already at `replied` is not an error on this screen — a family
  // answering a follow-up question is the normal case, and `proposalActions`
  // keeps Reply live for exactly that. The message still goes; only the stamp
  // is skipped, because the first reply is the one the tutor is waiting for.
  const alreadyReplied = !moved.ok && pitch.state === "replied";
  if (!moved.ok && !alreadyReplied) return { ok: false, message: moved.reason };

  /**
   * `Conversation` is between two `User`s; `TutorProposal.tutorId` is a `Tutor`
   * id. A tutor row without a login cannot be messaged at all, so the family is
   * told that plainly instead of having their reply vanish into a thread
   * nobody reads.
   */
  if (!row.tutor.userId) {
    return {
      ok: false,
      message: `${pitch.tutorName} does not have a dashboard login yet, so we cannot pass a message on. Message the team and we will.`,
    };
  }

  const conversation = await openConversation(studentUserId, row.tutor.userId);
  const posted = await postMessage(studentUserId, conversation.id, body);
  if ("error" in posted) {
    return {
      ok: false,
      message:
        posted.error === "NOT_FOUND"
          ? "We could not open that conversation. Please message the team."
          : // `error` is optional on the result type. An empty refusal would
            // render as a blank red box, which reads as the page breaking.
            (posted.error ?? "We could not send your reply. Please try again."),
    };
  }

  if (!alreadyReplied) {
    await prisma.tutorProposal.update({
      where: { id: pitch.id },
      data: { state: "replied", repliedAt: now },
    });
  }

  revalidatePath(PATH);
  return { ok: true, message: `Sent to ${pitch.tutorName}. Their answer lands in your messages.` };
}

/**
 * Accept one of the offered times.
 *
 * Four things happen, and they are one unit: the proposal is booked, the
 * request is matched so nobody else pitches for it, a `DemoRequest` carries the
 * family to the tutor's own queue, and `unmaskRequest` is the door that lets it
 * — the family's details were masked in the tutor's feed and this acceptance is
 * the only thing that opens them. `unmaskRequest` checks the acceptance against
 * BOTH ids and throws otherwise, which is why it is called before any write and
 * why its result, not the raw row, is what the hand-off is built from.
 */
async function bookPitch(
  pitch: TutorPitch,
  row: PitchRow,
  user: { id: string; email: string; firstName: string | null; lastName: string | null },
  wanted: string | null,
  now: Date,
): Promise<ProposalReply> {
  const ahead = futureSlots(pitch, now);
  const asked = wanted ? new Date(wanted) : null;
  // The slot is named, not assumed. Accepting "the first one" would book a
  // family into a lesson they did not pick the moment a tutor offered three.
  const slot =
    asked && Number.isFinite(asked.getTime())
      ? ahead.find((at) => at.getTime() === asked.getTime())
      : ahead.length === 1
        ? ahead[0]
        : undefined;

  if (!slot) {
    return {
      ok: false,
      message: `Pick one of the times ${pitch.tutorName} offered — that one has passed or is no longer on the proposal.`,
    };
  }

  const request = row.request;
  if (!MODES.has(request.mode) || !URGENCIES.has(request.urgency)) {
    return {
      ok: false,
      message: "We could not read that request. Please message the team and we will book this for you.",
    };
  }

  const moved = applyTransition(asRule(pitch), "booked", { at: now });
  if (!moved.ok) return { ok: false, message: moved.reason };

  const contact = await studentContact(user);

  /**
   * Through the masking door rather than around it.
   *
   * `maskRequest` is the only constructor of a `MaskedRequest` and
   * `unmaskRequest` the only thing that opens one, so building both here is
   * what makes this the same boundary the tutor's feed enforces — rather than a
   * second place that assembles a family's contact details by hand.
   */
  const masked = maskRequest({
    id: request.id,
    subjectSlug: request.subjectSlug,
    subjectName: request.subjectName,
    curriculum: request.curriculum,
    citySlug: request.citySlug,
    areaName: request.areaName,
    mode: request.mode as TeachingMode,
    grade: request.grade,
    budgetBand: request.budgetBand,
    urgency: request.urgency as RequestUrgency,
    createdAt: request.createdAt,
    student: contact,
  });

  const acceptance: Acceptance = {
    requestId: pitch.requestId,
    tutorId: pitch.tutorId,
    acceptedAt: now,
  };

  let unmasked: UnmaskedRequest;
  try {
    unmasked = unmaskRequest(masked, contact, acceptance, pitch.tutorId);
  } catch (error) {
    // Only this one, by type. Anything else is a bug and must keep throwing.
    if (!(error instanceof MatchError)) throw error;
    return { ok: false, message: "We could not confirm that acceptance. Please message the team." };
  }

  const note = [
    `${unmasked.student.name || "The family"} accepted your proposal.`,
    [unmasked.subjectName, unmasked.grade, unmasked.mode, unmasked.areaName]
      .filter(Boolean)
      .join(" · "),
    // The rate as the tutor quoted it, so the first lesson does not start with
    // a disagreement about the price. A string from Decimal(12,2), never parsed.
    pitch.rate ? `Rate agreed: ${pitch.currency} ${pitch.rate} per hour.` : null,
    /**
     * The phone, and this is the only place it ever reaches a tutor.
     *
     * `requestFeed` joins `User`, which has no phone column, so a masked
     * request's phone is an empty string by construction — a tutor browsing
     * open requests cannot see one even if the masking were lifted. It lives on
     * `StudentProfile`, and it crosses to this tutor here because the family
     * accepted THIS proposal, which is the condition `unmaskRequest` exists to
     * enforce.
     */
    unmasked.student.phone ? `Reach them on ${unmasked.student.phone}.` : null,
  ]
    .filter(Boolean)
    .join(" ");

  /**
   * One transaction. A booked proposal whose request is still open invites a
   * second tutor to pitch for a family that has already chosen; a matched
   * request with no `DemoRequest` leaves the tutor with a proposal marked
   * booked and no way to reach anybody.
   */
  await prisma.$transaction([
    prisma.tutorProposal.update({
      where: { id: pitch.id },
      data: { state: "booked", closedAt: now },
    }),
    prisma.studentRequest.update({
      where: { id: pitch.requestId },
      data: { status: "matched", closedAt: now, closeReason: "booked" },
    }),
    prisma.demoRequest.create({
      data: {
        studentId: user.id,
        // A `Tutor` id on this table, and a `User` id on `DemoBooking`. The two
        // are not interchangeable and mixing them shows a tutor somebody
        // else's family.
        tutorId: pitch.tutorId,
        subject: unmasked.subjectName,
        preferredAt: slot,
        notes: note,
        status: "new",
      },
    }),
  ]);

  revalidatePath(PATH);
  return {
    ok: true,
    message: `Booked with ${pitch.tutorName}. They have your details now and will confirm the time.`,
  };
}

/**
 * The family's contact details, as the masking module's own shape.
 *
 * The phone lives on `StudentProfile`, not on `User` — which is why the tutor's
 * request feed carries an empty one: it reads `User` alone. An empty string
 * rather than a null because that is what the type says a phone is, and a
 * missing phone is not a reason to refuse a booking the family just made.
 */
async function studentContact(user: {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
}): Promise<StudentContact> {
  const profile = await prisma.studentProfile.findUnique({
    where: { userId: user.id },
    select: { phone: true },
  });

  return {
    name: [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.email,
    email: user.email,
    phone: profile?.phone ?? "",
  };
}

/* ------------------------------------------------------------- book a demo */

/**
 * What pressing Book did.
 *
 * `request` is not a failure. It is a time this page cannot confirm by itself
 * — outside the tutor's hours, a tutor with no login, a tutor a person has to
 * decide about — so nothing is written here, and the sheet sends it down the
 * request path that already exists (`createBooking`) and then shows this
 * sentence. That keeps the backend the one place a request is made.
 */
export type DemoBookingReply =
  | {
      kind: "booked";
      message: string;
      sessionId: string;
      /** `/studio/<sessionId>/`. The classroom is the join link. */
      studioHref: string;
      startsAt: string;
      minutes: number;
      subject: string;
    }
  | { kind: "request"; message: string }
  /** `guardian` asks the sheet to show the parent-or-guardian fields (phase14). */
  | { kind: "refused"; message: string; guardian?: true };

type NotBooked = Extract<DemoBookingReply, { kind: "request" | "refused" }>;

const refused = (message: string): NotBooked => ({ kind: "refused", message });
const asRequest = (message: string): NotBooked => ({ kind: "request", message });

const DAY_MS = 86_400_000;

/**
 * Book a free demo into one of the tutor's real open hours.
 *
 * §S3: "pick from real `TutorAvailability`, confirm, get a Studio link". When
 * the time sits inside the tutor's own windows — in the tutor's zone, minus
 * their exceptions and every closure — nothing else holds it, and the tutor has
 * a login, this writes the `DemoBooking`, its `DemoRequest` and the class in
 * one transaction and opens the room. Nobody confirms it by hand, so the checks
 * a person would have made are made here:
 *
 *   - **§S6's consent gate**, as the request path applies it. `AGE_UNKNOWN`
 *     passes there, so it passes here: one booking must not be refused on one
 *     path and allowed on the other.
 *   - **The clash, re-read under a lock.** Two families pressing Book on the
 *     same free hour would otherwise both read it as free and both be booked.
 *   - **The tutor's say.** A tutor not taking new students, or one who has
 *     blocked this account, is not booked into by a page. Both become a
 *     request, worded the same as any other, because a block is silent
 *     (`src/lib/chat/safety.ts`).
 */
export async function bookDemo(input: {
  tutorId: string;
  subject: string;
  /** ISO. The sheet converts the browser's wall clock before it sends. */
  scheduledAt: string;
  notes?: string | null;
  /** Phase 14: for an under-18 student with no agreement on record. */
  guardianEmail?: string;
  guardianConsent?: boolean;
}): Promise<DemoBookingReply> {
  const user = await getStudentUser();
  if (!user?.id) return refused("Please sign in again.");

  const subject = String(input.subject ?? "").trim().slice(0, 160);
  const when = new Date(String(input.scheduledAt ?? ""));
  if (!subject || !Number.isFinite(when.getTime())) return refused("Please choose a subject and a date and time.");
  if (when.getTime() <= Date.now()) return refused("Please pick a time in the future.");
  const notes = String(input.notes ?? "").trim().slice(0, 2000) || null;

  try {
    const tutor = await prisma.tutor.findFirst({
      // The tutors the request path will book: published and approved.
      where: { id: String(input.tutorId ?? ""), deletedAt: null, status: "active", approved: true },
      select: {
        id: true,
        userId: true,
        displayName: true,
        acceptingStudents: true,
        owner: { select: { email: true } },
      },
    });
    if (!tutor) return refused("That tutor is not taking bookings right now.");
    if (tutor.userId === user.id) return refused("You cannot book a demo with yourself.");

    const name = tutor.displayName;
    const first = name.split(" ")[0] || name;
    const tutorUserId = tutor.userId;
    const tutorEmail = tutor.owner?.email;
    // `ensureStudioRoom` cannot seat a tutor without a login, so there is no
    // room to promise — this is the request that reaches the team.
    if (!tutorUserId || !tutorEmail) {
      return asRequest(
        `Demo request for ${name} sent. ${first} has not set up their dashboard yet, so our team will confirm the time with you by phone or email.`,
      );
    }

    const consent = demoConsentStep(
      await minorConsentFor(user.id, new Date()),
      { guardianEmail: input.guardianEmail, guardianConsent: input.guardianConsent },
      user.email,
    );
    if (consent.kind === "refuse") return refused(consent.message);
    if (consent.kind === "ask") return { kind: "refused", message: consent.message, guardian: true };
    /**
     * A pending request, not an agreement: the guardian is emailed a
     * single-use link and confirms there (`guardian-consent.ts`); the free
     * demo books meanwhile. It never clears a paid booking, and
     * `guardianConsentAt` is no longer stamped here — nobody has agreed yet.
     * Only the daily cap is read now, to refuse early: the request is written
     * once this booking is not refused, so a taken hour neither emails the
     * guardian about a demo that never happened nor spends one of the day's
     * requests. The write counts again under a per-student lock
     * (`recordGuardianRequest`), so parallel bookings cannot pass the cap.
     */
    const guardian =
      consent.kind === "record"
        ? {
            studentId: user.id,
            studentName: [user.firstName, user.lastName].filter(Boolean).join(" ").trim(),
            guardianEmail: consent.guardianEmail,
          }
        : null;
    if (guardian && (await guardianCapReached(user.id))) return refused(GUARDIAN_CAP_MESSAGE);
    // A request goes on to the request path, whose own gate reads the row, so
    // the row is written before the reply. Null is a cap a parallel booking
    // used up since the check above: no row, so no request either.
    const requested = async (reply: NotBooked): Promise<NotBooked> => {
      if (guardian && (await requestGuardianConsent(guardian)) === null) return refused(GUARDIAN_CAP_MESSAGE);
      return reply;
    };
    const guardianColumns =
      guardian && (await columnReady("DemoBooking", "guardianConsentAt")) ? { guardianEmail: guardian.guardianEmail } : {};

    const answered = asRequest(
      `Demo request for ${name} sent. ${first} will confirm it or offer another time — you will see the answer on your schedule.`,
    );
    if (!tutor.acceptingStudents) return requested(answered);
    if (await blockRefusal(user.id, { studentId: user.id, tutorId: tutorUserId })) return requested(answered);

    // A day either side: which local date an instant falls on depends on the
    // zone, so `coveredByAvailability` reads the neighbouring dates too.
    const hours = await openHoursBetween(
      tutor.id,
      user.id,
      new Date(when.getTime() - DAY_MS),
      new Date(when.getTime() + DAY_MS),
    );
    // No grid is a tutor who has not set their hours, not one free all week.
    if (hours.grid.length === 0) return requested(answered);

    const candidate: SessionWindow = {
      id: "demo",
      scheduledAt: when,
      durationMinutes: DEMO_MINUTES,
      tutorId: tutor.id,
      studentId: user.id,
    };
    const studentName = [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.email;

    const outcome = await prisma.$transaction(async (tx) => {
      // The clash read and the writes after it are only atomic with the
      // tutor's row held: this is what serialises two families on one hour.
      await tx.$queryRaw`SELECT id FROM "Tutor" WHERE id = ${tutor.id} FOR UPDATE`;

      const booked = await bookedBetween(
        tx,
        { tutorId: tutor.id, tutorUserId, studentId: user.id },
        { gte: new Date(when.getTime() - DAY_MS / 2), lt: new Date(when.getTime() + DAY_MS / 2) },
      );
      const verdict = slotVerdict(checkBooking(candidate, hours, { booked }).problems, name, first);
      if (verdict) return verdict;

      // One live demo per family per tutor. Every booking here is a confirmed
      // class, so without this one account could take every open hour of a
      // tutor's week. Read under the same lock, so two tabs cannot both pass.
      const live = await tx.demoBooking.findMany({
        where: {
          studentId: user.id,
          tutorId: tutorUserId,
          status: { in: ["requested", "confirmed"] },
          scheduledAt: { gt: new Date() },
        },
        select: { id: true },
        take: 1,
      });
      if (live.length > 0) {
        return refused(
          `You already have a demo booked with ${first}. Once it has happened, or if you cancel it, you can book another.`,
        );
      }

      // In the booking's transaction, so a booking that rolls back leaves no
      // request behind; before its writes, so a cap a parallel booking used up
      // since the check above refuses with nothing written.
      const guardianToken = guardian ? await recordGuardianRequest(tx, guardian) : null;
      if (guardian && guardianToken === null) return refused(GUARDIAN_CAP_MESSAGE);

      const booking = await tx.demoBooking.create({
        data: {
          studentId: user.id,
          tutorId: tutorUserId,
          subject,
          scheduledAt: when,
          notes,
          status: "confirmed",
          ...guardianColumns,
        },
        select: { id: true },
      });
      // The row the admin desk and the family's request list read, already
      // answered: nobody had to schedule this one.
      await tx.demoRequest.create({
        data: {
          studentId: user.id,
          tutorId: tutor.id,
          subject,
          preferredAt: when,
          notes,
          status: "scheduled",
          demoBookingId: booking.id,
        },
      });
      const sessionId = await attachDemoSession(tx, {
        bookingId: booking.id,
        tutorId: tutor.id,
        tutorUserId,
        studentId: user.id,
        studentName,
        subject,
        scheduledAt: when,
        durationMinutes: DEMO_MINUTES,
        createdById: user.id,
        zone: hours.timezone,
      });
      return { kind: "booked" as const, sessionId, guardianToken };
    });

    if (outcome.kind === "request") return requested(outcome);
    if (outcome.kind !== "booked") return outcome;
    // After the commit: sent from inside it, the email could announce a booking
    // that then rolled back.
    const emailed =
      guardian && outcome.guardianToken ? await emailGuardianLink({ ...guardian, token: outcome.guardianToken }) : false;

    await announceDemo({
      sessionId: outcome.sessionId,
      subject,
      startsAt: when,
      minutes: DEMO_MINUTES,
      zone: hours.timezone,
      student: { id: user.id, email: user.email, name: studentName },
      tutor: { userId: tutorUserId, email: tutorEmail, name },
    });

    revalidatePath(PATH);
    revalidatePath("/student/schedule");
    revalidatePath("/student");
    return {
      kind: "booked",
      message: `Booked: ${subject} with ${name}. The classroom opens ten minutes before the start.${
        !guardian
          ? ""
          : emailed
            ? ` We have emailed ${guardian.guardianEmail} to confirm their agreement.`
            : ` We could not email ${guardian.guardianEmail} to confirm their agreement. Invite them under Parent and family on your Account page, and they can agree from their own login.`
      }`,
      sessionId: outcome.sessionId,
      studioHref: studioPath(outcome.sessionId),
      startsAt: when.toISOString(),
      minutes: DEMO_MINUTES,
      subject,
    };
  } catch {
    // Swallowed for the reason `respondToProposal` gives: a thrown server
    // action reaches the family as an opaque digest, not a sentence.
    return refused("We could not book that. Please try again, or message the team.");
  }
}

/**
 * What a slot's problems mean to a family pressing Book.
 *
 * Only `outside-availability`, alone, becomes a request: asking for a time the
 * tutor does not keep open is how families have always booked, and the tutor
 * may say yes. The rest are refusals the family can fix in a click — the hour
 * is taken, or nobody teaches that day — and a request for them would only
 * queue a "no" for the tutor to type.
 */
function slotVerdict(problems: readonly BookingProblem[], name: string, first: string): NotBooked | null {
  if (problems.length === 0) return null;

  const blocking = problems.find((problem) => problem.code !== "outside-availability");
  if (!blocking) {
    return asRequest(
      `Demo request for ${name} sent. That time is outside ${first}'s open hours, so ${first} will confirm it or offer another — you will see the answer on your schedule.`,
    );
  }

  switch (blocking.code) {
    case "tutor-busy":
      return refused(`${first} already has a class at that time. Pick another time inside their hours.`);
    case "student-busy":
      return refused("You already have a class at that time. Pick another time.");
    case "holiday":
      return refused(
        blocking.holiday?.scope === "student"
          ? `That time is inside time away on your calendar (${blocking.holiday.name}). Pick another day.`
          : `${first} is not teaching then (${blocking.holiday?.name ?? "a closure"}). Pick another day.`,
      );
    default:
      return refused("Please pick a real date and time.");
  }
}
