import "server-only";

/**
 * The student's side of `TutorProposal` (studentplan.md §S3).
 *
 * A tutor's pitch was write-only until this file existed: `t2-actions.ts`
 * inserted the row and could withdraw it, and nothing else in the product ever
 * read one. So no proposal could reach `viewed`, `replied`, `booked` or
 * `declined` — the four states the migration's CHECK constraint, the tutor's
 * own screen and the decline-reason column were all built for.
 *
 * Two jobs, and they belong together:
 *
 *   1. **Read** every proposal sent to this student, scoped through the request
 *      they answer (`request.studentId`). There is no student column on
 *      `TutorProposal`, and that is the point: the only way to reach one is via
 *      a request the student owns, so a proposal cannot be read by naming it.
 *   2. **Stamp `viewedAt`** on the ones the student is now looking at. Opening
 *      the page IS the view, so this is the one honest place to record it —
 *      a separate "mark as read" call would record a tap on a button, which is
 *      not the thing the tutor is being told about.
 */

import { isViewingAs } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import {
  applyTransition,
  isTerminal,
  type Proposal,
  type ProposalState,
} from "@/lib/tutor/proposal-state";

import { isMissingSchema } from "./payments";
import {
  effectiveState,
  requestStateFromStatus,
  type TutorPitch,
} from "./proposals";

/**
 * One select, shared with the write path.
 *
 * `actions.ts` re-reads a single proposal before it changes one and has to
 * judge it on exactly the row this page judged it on. Two selects and two
 * shapers drift, and the drift shows up as a button the page offered and the
 * action refuses.
 *
 * `tutor.userId` and `request.studentId` are here for that write path — a
 * message needs the tutor's login and a `DemoRequest` needs the student's id.
 * `shapePitch` does not copy either into its result, so neither reaches a
 * component.
 */
export const PITCH_SELECT = {
  id: true,
  requestId: true,
  tutorId: true,
  state: true,
  declineReason: true,
  pitch: true,
  rate: true,
  currency: true,
  slots: true,
  sentAt: true,
  viewedAt: true,
  repliedAt: true,
  closedAt: true,
  tutor: { select: { displayName: true, userId: true } },
  request: {
    select: {
      id: true,
      studentId: true,
      status: true,
      subjectName: true,
      subjectSlug: true,
      curriculum: true,
      grade: true,
      mode: true,
      urgency: true,
      citySlug: true,
      cityName: true,
      areaName: true,
      budgetBand: true,
      createdAt: true,
    },
  },
} as const;

export type PitchRow = {
  id: string;
  requestId: string;
  tutorId: string;
  state: string;
  declineReason: string | null;
  pitch: string;
  /** `Decimal?`. Converted with `.toString()` here and nowhere else. */
  rate: { toString(): string } | null;
  currency: string;
  slots: Date[];
  sentAt: Date;
  viewedAt: Date | null;
  repliedAt: Date | null;
  closedAt: Date | null;
  tutor: { displayName: string; userId: string | null };
  request: {
    id: string;
    studentId: string;
    status: string;
    subjectName: string;
    subjectSlug: string;
    curriculum: string;
    grade: string;
    mode: string;
    urgency: string;
    citySlug: string | null;
    cityName: string | null;
    areaName: string | null;
    budgetBand: string | null;
    createdAt: Date;
  };
};

const STATES: ReadonlySet<string> = new Set<ProposalState>([
  "sent",
  "viewed",
  "replied",
  "booked",
  "declined",
  "withdrawn",
  "expired",
]);

/** True for one of the seven. An unknown state is dropped, never defaulted. */
export const isProposalState = (state: string): state is ProposalState => STATES.has(state);

/**
 * A row as the rules and the surface want it.
 *
 * `budget` is deliberately null. `StudentRequest.budgetBand` is a BAND — "₹800
 * to ₹1,200" — and `StudentRequest`'s own comment says why it is a band and not
 * a figure. `StudentRequest.budget` would be the thing to read, there is no such
 * column, and `demandHandoff` puts this field straight into `Lead.value`, which
 * is a `Decimal`. Sending a band there is a 500 on an ops table, so the lead
 * carries no expected value rather than a wrong one.
 */
export function shapePitch(row: PitchRow): TutorPitch {
  const requestState = requestStateFromStatus(row.request.status);

  return {
    id: row.id,
    requestId: row.requestId,
    tutorId: row.tutorId,
    tutorName: row.tutor.displayName,
    state: row.state as ProposalState,
    // No expiry column on `TutorProposal`. Null means "no deadline", which is
    // what the row says; `effectiveState` then never reports `expired` for one
    // of these, and the tutor's withdraw is the only way a live pitch ends.
    expiresAt: null,
    slots: row.slots ?? [],
    pitch: row.pitch,
    rate: row.rate?.toString() ?? null,
    currency: row.currency,
    sentAt: row.sentAt,
    viewedAt: row.viewedAt,
    repliedAt: row.repliedAt,
    declineReason: row.declineReason,
    request: {
      id: row.request.id,
      state: requestState,
      // A matched request was matched by a booking — that is the only thing in
      // the product that sets `matched`. `found-elsewhere` and `withdrawn` are
      // closures nothing writes on this path yet, so they are not guessed at.
      outcome: requestState === "matched" ? "booked" : null,
      /**
       * An open `StudentRequest` is already open to others, by construction:
       * `requestFeed` shows every open request to every matching verified
       * tutor. So the verb has nothing to grant and `proposalActions` disables
       * it with "Other tutors can already send you proposals" — which is true,
       * rather than a button that would write nothing.
       */
      openToOthers: requestState === "open",
      subject: row.request.subjectName,
      curriculum: row.request.curriculum,
      city: row.request.cityName ?? row.request.citySlug,
      // `StudentRequest` has no language column. Null, not "English".
      language: null,
      budget: null,
    },
  };
}

export type ProposalInbox =
  /** `StudentRequest` / `TutorProposal` are not on this environment yet. */
  | { state: "not-migrated" }
  | { state: "ready"; proposals: TutorPitch[] };

/** How many pitches one student can be holding before the page truncates. */
const INBOX_CAP = 50;

/**
 * Every pitch sent to this student, newest first, with the new ones stamped.
 *
 * `now` is a parameter so the page's single clock decides what "still ahead"
 * means — the same reason every function in `proposals.ts` takes one.
 */
export async function loadProposalInbox(studentId: string, now: Date): Promise<ProposalInbox> {
  if (!studentId) return { state: "ready", proposals: [] };

  let rows: PitchRow[];
  try {
    rows = (await prisma.tutorProposal.findMany({
      where: { request: { studentId } },
      orderBy: { sentAt: "desc" },
      take: INBOX_CAP,
      select: PITCH_SELECT,
    })) as unknown as PitchRow[];
  } catch (error) {
    // By code only — P2021 / P2022 / 42P01 / 42703. A database that is merely
    // down must keep throwing: an empty proposals list is a claim, and the
    // claim "no tutor has pitched for you" is the worst one to make wrongly.
    if (isMissingSchema(error)) return { state: "not-migrated" };
    throw error;
  }

  const kept = rows.filter((row) => isProposalState(row.state));
  const proposals = kept.map(shapePitch);

  await stampViewed(proposals, now);

  return { state: "ready", proposals };
}

/**
 * Move every unseen pitch to `viewed`, in one statement.
 *
 * The decision is `applyTransition`'s, not a `WHERE state = 'sent'`: the ranks
 * in `proposal-state.ts` are what make a declined proposal unable to go back to
 * viewed, and a second copy of that rule in SQL is a second copy to get wrong.
 * Only the ids it agreed to are sent.
 *
 * `viewedAt` is overwritten rather than preserved because this function is the
 * only thing that writes it and it moves the state in the same statement — so a
 * row that is still `sent` has never been stamped, and "first opened" is the
 * timestamp the tutor sees.
 */
async function stampViewed(proposals: TutorPitch[], now: Date): Promise<void> {
  const ids = proposals
    .filter((pitch) => {
      const asRule: Proposal = {
        id: pitch.id,
        requestId: pitch.requestId,
        tutorId: pitch.tutorId,
        state: pitch.state,
        history: [],
      };
      return applyTransition(asRule, "viewed", { at: now }).ok;
    })
    .map((pitch) => pitch.id);

  // Staff viewing the dashboard as this family have not opened anything themselves.
  if (ids.length === 0 || (await isViewingAs())) return;

  try {
    await prisma.tutorProposal.updateMany({
      where: { id: { in: ids } },
      data: { state: "viewed", viewedAt: now },
    });
  } catch (error) {
    // A stamp that cannot be written must not blank a page the student is
    // reading. The read above already proved the table is there, so anything
    // caught here is a write-side failure and the only thing lost is the
    // "opened" line on the tutor's screen.
    if (!isMissingSchema(error)) throw error;
    return;
  }

  // The rows in hand are what the page renders, so they carry the state that
  // was just written. Returning `sent` after stamping `viewed` would show the
  // family one thing and the tutor another for the life of the request.
  for (const pitch of proposals) {
    if (pitch.state === "sent") {
      pitch.state = "viewed";
      pitch.viewedAt = now;
    }
  }
}

/** How many pitches still need an answer. The count on the metric rail. */
export function liveProposals(proposals: readonly TutorPitch[], now: number): TutorPitch[] {
  return proposals.filter((pitch) => !isTerminal(effectiveState(pitch, now)));
}
