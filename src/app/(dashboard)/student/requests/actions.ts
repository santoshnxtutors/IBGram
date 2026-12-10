"use server";

/**
 * The writes behind "Ask for a tutor": post a `StudentRequest`, or close one.
 *
 * Until this file there was no writer anywhere in the repo, so the tutor's
 * request feed, the request half of their work desk and the count on its tab
 * were zero by construction, and no `TutorProposal` could ever exist.
 *
 * ## What the action trusts
 *
 * Nothing from the form except the family's choices. The student is the
 * session's; the subject's slug AND name are re-read from a reachable tutor's
 * own `TutorSubject` row; the city is re-read from a `TutorLocation`; mode and
 * urgency must be in the sets `requestFeed` filters on. A `"use server"`
 * export is a public POST endpoint, and the feed drops a row it cannot read
 * without a word, so a value it would drop is refused here with a sentence
 * instead of being stored for nobody.
 */

import { revalidatePath } from "next/cache";
import { Curriculum } from "@prisma/client";

import { MODES, URGENCIES } from "@/app/(dashboard)/tutor/_lib/t2-data";
import { getStudentUser } from "@/lib/student/viewer";
import { prisma } from "@/lib/db";
import { isMissingSchema } from "@/lib/student/payments";
import { STATE_LABELS, canTransition, type ProposalState } from "@/lib/tutor/proposal-state";
import type { RequestUrgency, TeachingMode } from "@/lib/tutor/request-matching";

import {
  BUDGET_BANDS,
  FAMILY_CURRICULA,
  IN_PERSON_LOCATION,
  REACHABLE_SUBJECT,
  audienceOf,
  type AskedRequest,
} from "./request-desk";

const PATH = "/student/requests";

/** Local, like every actions file here: each export of a `"use server"` module is an endpoint. */
type Reply = { ok: true; message: string } | { ok: false; error: string };

const CURRICULA: ReadonlySet<string> = new Set(FAMILY_CURRICULA);
const BANDS: ReadonlySet<string> = new Set(BUDGET_BANDS);

/** Free text a tutor reads, so it is kept to a line. */
const GRADE_MAX = 60;
const AREA_MAX = 60;

/**
 * Eight digits, joined only by what a phone number is written with.
 *
 * DIGITS are counted, not characters. Counting characters made "Grade 11 - 12"
 * a seven-character run and refused it as a phone number.
 */
const PHONE = /\d(?:[\s().+-]*\d){7}/;

/**
 * A four-digit year, skipped before counting. An academic year is the commonest
 * number in a grade ("Year 12 (2026-27)", "DP1 2025-2026") and is never a phone.
 */
const YEAR = /\b(?:19|20)\d{2}\b/g;

/**
 * An email address, or a phone number.
 *
 * The grade and the area are the only free text on a request, and every
 * matching tutor reads both BEFORE the family accepts anyone — a number typed
 * into either walks straight past the masking `request-matching.ts` exists
 * for. "Sector 56" and "Flat 1204" stay far under eight digits; a mobile is ten.
 *
 * ponytail: a heuristic. A number spelled out in words gets through, and so
 * does a landline whose first four digits read as a year ("2024 5678").
 */
const contactLike = (value: string): boolean => value.includes("@") || PHONE.test(value.replace(YEAR, ""));

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
};

const NOT_ON = "Requests are not switched on here yet — the database migration for them has not run.";
const FAILED = "We could not save that. Please try again, or message the team.";

/**
 * Post one request.
 *
 * Returns a sentence either way rather than throwing: a thrown server action
 * reaches the browser as an opaque digest, and the family would not know
 * whether anything was posted.
 */
export async function postStudentRequest(form: FormData): Promise<Reply> {
  const user = await getStudentUser();
  if (!user?.id) return { ok: false, error: "Please sign in again." };
  // The layout redirects a tutor away from this page; it does not guard the
  // endpoint, and a tutor's own name in the feed is the confusion this stops.
  if (user.accountType === "tutor") {
    return { ok: false, error: "Requests come from a student account. Tutors find them under Requests in my subjects." };
  }

  const curriculum = text(form, "curriculum");
  const subjectSlug = text(form, "subjectSlug");
  const grade = text(form, "grade");
  const mode = text(form, "mode");
  const urgency = text(form, "urgency");
  const band = text(form, "budgetBand");
  // Online ignores geography in matching, so an online request keeps none —
  // `StudentRequest.citySlug` is "null for an online-only ask".
  const inPerson = mode !== "online";
  const citySlug = inPerson ? text(form, "citySlug") : "";
  const areaName = inPerson ? text(form, "areaName") : "";

  // The shape first: these are the ones the family fixes in the form in front of them.
  if (!CURRICULA.has(curriculum)) return { ok: false, error: "Pick IB or IGCSE — the one your child studies." };
  if (!subjectSlug) return { ok: false, error: "Pick the subject you need a tutor for." };
  if (!grade) return { ok: false, error: "Say which year or grade — tutors pitch differently for each." };
  if (grade.length > GRADE_MAX) return { ok: false, error: `Keep the year or grade under ${GRADE_MAX} characters.` };
  if (!MODES.has(mode)) return { ok: false, error: "Pick online, at home, or either." };
  if (!URGENCIES.has(urgency)) return { ok: false, error: "Say how soon you need somebody." };
  if (band && !BANDS.has(band)) return { ok: false, error: "Pick a budget from the list, or leave it as not sure." };
  if (inPerson && !citySlug) {
    return { ok: false, error: "Lessons at home need a city, so the tutors who can get there see it." };
  }
  if (areaName.length > AREA_MAX) return { ok: false, error: `Keep the area under ${AREA_MAX} characters.` };
  if (contactLike(grade) || contactLike(areaName)) {
    return {
      ok: false,
      error:
        "Leave your phone number and email out — every matching tutor reads this before you choose one, and they get your details when you book.",
    };
  }

  let audience: number;
  try {
    // BOTH-tagged rows count, exactly as the form offered them.
    const subject = await prisma.tutorSubject.findFirst({
      where: { ...REACHABLE_SUBJECT, subjectSlug, curriculum: { in: [curriculum as Curriculum, Curriculum.BOTH] } },
      select: { subjectSlug: true, subjectName: true },
    });
    if (!subject) {
      return { ok: false, error: "Pick a subject from the list — no tutor taking new students teaches that one now." };
    }

    const city = inPerson
      ? await prisma.tutorLocation.findFirst({
          where: { ...IN_PERSON_LOCATION, citySlug },
          select: { citySlug: true, cityName: true },
        })
      : null;
    if (inPerson && !city) {
      return {
        ok: false,
        error: "No tutor taking new students teaches at home in that city now. Ask for online lessons, or pick a city from the list.",
      };
    }

    /**
     * One open request per subject. A second one is the same card twice in
     * every matching tutor's feed, and two tutors pitching for what is one
     * family's one need.
     *
     * ponytail: check-then-insert, so two submits in the same instant can both
     * pass. The race-proof version is a partial unique index on (studentId,
     * subjectSlug, curriculum) WHERE status = 'open', which is a migration; the
     * form disables its button while a post is in flight.
     */
    const open = await prisma.studentRequest.findFirst({
      where: { studentId: user.id, status: "open", subjectSlug: subject.subjectSlug, curriculum },
      select: { id: true },
    });
    if (open) {
      return {
        ok: false,
        error: `You already have an open request for ${subject.subjectName}. Close it below to post a different one.`,
      };
    }

    // Mode and urgency were checked against the feed's own sets above.
    const asked: AskedRequest = {
      subjectSlug: subject.subjectSlug,
      subjectName: subject.subjectName,
      curriculum,
      grade,
      mode: mode as TeachingMode,
      urgency: urgency as RequestUrgency,
      citySlug: city?.citySlug ?? null,
      areaName: areaName || null,
      budgetBand: band || null,
    };

    /**
     * Counted before the write, by the matcher. The subject and the city are
     * each taught by somebody, but not necessarily by the same somebody: the
     * city list is every subject's, so "Physics HL, at home in Gurugram" can
     * reach nobody. That is refused with a way forward rather than stored for
     * nobody under a "Posted".
     */
    audience = await audienceOf(asked);
    if (audience === 0) {
      const way = !city ? "online" : mode === "home" ? `at home in ${city.cityName}` : `in ${city.cityName}`;
      return {
        ok: false,
        error: `No tutor who teaches ${subject.subjectName} ${way} is taking new students right now, so nobody would see this request. ${
          city ? "Ask for online lessons instead, or message the team." : "Message the team and they will look by hand."
        }`,
      };
    }

    await prisma.studentRequest.create({
      data: { ...asked, studentId: user.id, cityName: city?.cityName ?? null },
      select: { id: true },
    });
  } catch (error) {
    return { ok: false, error: isMissingSchema(error) ? NOT_ON : FAILED };
  }

  revalidatePath(PATH);
  return {
    ok: true,
    message: `Posted. ${audience} ${audience === 1 ? "tutor" : "tutors"} can see it now, and proposals arrive on your Tutors page.`,
  };
}

/** The two ways a family ends a request. Kept apart: one is a lost deal, the other a need that went away. */
const OUTCOMES: ReadonlySet<string> = new Set(["found-elsewhere", "withdrawn"]);

/** Every state a pitch can still leave, asked of the state machine rather than listed again here. */
const EXPIRABLE = (Object.keys(STATE_LABELS) as ProposalState[]).filter(
  (state) => canTransition(state, "expired").ok,
);

/**
 * Close one of the family's own open requests.
 *
 * The pitches still waiting on it move to `expired` in the same transaction.
 * Left alone they would sit under "Still in play" on each tutor's screen for a
 * family that has gone. `expired` rather than `declined`: nobody said no to
 * them, so they need no reason, and `canSendProposal` lets those tutors pitch
 * again if the family ever asks again.
 */
export async function closeStudentRequest(input: { requestId: string; outcome: string }): Promise<Reply> {
  const user = await getStudentUser();
  if (!user?.id) return { ok: false, error: "Please sign in again." };
  if (!OUTCOMES.has(input.outcome)) return { ok: false, error: "Say why you are closing it." };

  const now = new Date();
  let closed: boolean;
  try {
    closed = await prisma.$transaction(async (tx) => {
      // Scoped to the session's student and to `open`: another family's id,
      // or a request already matched, closes nothing and expires nothing.
      const request = await tx.studentRequest.updateMany({
        where: { id: input.requestId, studentId: user.id, status: "open" },
        data: { status: "closed", closedAt: now, closeReason: input.outcome },
      });
      if (request.count === 0) return false;

      await tx.tutorProposal.updateMany({
        where: { requestId: input.requestId, state: { in: EXPIRABLE } },
        data: { state: "expired", closedAt: now },
      });
      return true;
    });
  } catch (error) {
    return { ok: false, error: isMissingSchema(error) ? NOT_ON : FAILED };
  }

  if (!closed) return { ok: false, error: "That request is already closed." };

  revalidatePath(PATH);
  revalidatePath("/student/tutors");
  return {
    ok: true,
    message:
      input.outcome === "found-elsewhere"
        ? "Closed — glad you found someone. Tutors no longer see it."
        : "Closed. Tutors no longer see it.",
  };
}
