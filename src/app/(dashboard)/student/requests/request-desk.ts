import "server-only";

import type { Prisma } from "@prisma/client";

import { matchableTutor } from "@/app/(dashboard)/tutor/_lib/t2-rules";
import { prisma } from "@/lib/db";
import { isMissingSchema } from "@/lib/student/payments";
import { matchOpenRequests, type OpenRequest } from "@/lib/tutor/request-matching";

/**
 * "Ask for a tutor" — the reads, and the vocabulary the form and its action
 * share (studentplan.md §S3).
 *
 * ## Why the subject is picked, never typed
 *
 * `matchOpenRequests` compares `StudentRequest.subjectSlug` with
 * `TutorSubject.subjectSlug`, and three writers fill that column with three
 * different slug functions: the tutor's own profile and the admin create form
 * strip punctuation and spell `&` as "and", the admin edit form only swaps
 * spaces for dashes, and the onboarding script drops `&` altogether. Live rows
 * include `english-(second-language)` and
 * `mathematics:-analysis-and-approaches-hl`, which no slug function the family
 * side could run would reproduce. A typed subject would match nobody and
 * nothing would say so. The stored slug is therefore one a reachable tutor
 * already has, chosen from a list, and the action re-checks it.
 */

/**
 * A tutor a posted request can actually reach: one whose feed exists and is
 * not empty by rule.
 *
 * Verified, and taking new students, because `matchOpenRequests` returns
 * nothing to anyone else. Signed in as a tutor, because `requestFeed` is only
 * ever built for a tutor's own session — the onboarding scripts create
 * verified profiles with no login at all, and those are shown to families but
 * can never open a request. A subject only such tutors teach is a request
 * nobody would ever see, and counting them made every number on the form too
 * high.
 */
export const REACHABLE_TUTOR = {
  verified: true,
  deletedAt: null,
  // Listed: the matcher blocks a paused or unapproved profile ("paused").
  status: "active",
  approved: true,
  acceptingStudents: true,
  owner: { is: { accountType: "tutor" } },
} satisfies Prisma.TutorWhereInput;

export const REACHABLE_SUBJECT = { tutor: REACHABLE_TUTOR } satisfies Prisma.TutorSubjectWhereInput;

/**
 * Somewhere a reachable tutor teaches in person.
 *
 * An in-person request with no city matches no tutor at all (see
 * `modeMatches`), so the cities offered are the ones where somebody says they
 * will travel. A city with only online tutors would be a promise the feed
 * cannot keep.
 */
export const IN_PERSON_LOCATION = {
  isActive: true,
  tutor: REACHABLE_TUTOR,
  OR: [{ homeTutoringAvailable: true }, { hybridTutoringAvailable: true }],
} satisfies Prisma.TutorLocationWhereInput;

/**
 * Per hour, in the currency proposals are written in (`sendProposalAction`
 * stores INR).
 *
 * A band, never a figure — `StudentRequest.budgetBand`'s own comment says why.
 * A fixed list also keeps free text, and any phone number typed into it, off
 * every matching tutor's feed.
 */
export const BUDGET_BANDS = [
  "Under ₹800 an hour",
  "₹800 to ₹1,200 an hour",
  "₹1,200 to ₹2,000 an hour",
  "₹2,000 to ₹3,000 an hour",
  "Over ₹3,000 an hour",
] as const;

/**
 * The curricula a family asks in. `StudentProfile.curriculum` is one or the
 * other: `BOTH` is a tutor's word ("I teach either"), so it is never what a
 * family picks — a tutor's BOTH-tagged subject is offered under each of these.
 */
export const FAMILY_CURRICULA = ["IB", "IGCSE"] as const;

/** How many of the family's own requests the page lists. */
const REQUEST_CAP = 50;

export type SubjectChoice = { curriculum: string; slug: string; name: string; tutors: number };
export type CityChoice = { slug: string; name: string; tutors: number };

export type MyRequest = {
  id: string;
  subjectName: string;
  curriculum: string;
  grade: string;
  mode: string;
  cityName: string | null;
  areaName: string | null;
  urgency: string;
  budgetBand: string | null;
  status: string;
  closeReason: string | null;
  createdAt: Date;
  /** Every proposal sent against it, in any state. */
  proposals: number;
};

export type RequestDesk =
  | { state: "not-migrated"; now: number }
  | {
      state: "ready";
      /** Read with the rows, so "posted 2d ago" is judged against the same instant. */
      now: number;
      requests: MyRequest[];
      subjects: SubjectChoice[];
      cities: CityChoice[];
      /** What the family already told us, to start the form from. Null when they have no profile. */
      profile: { curriculum: string; grade: string; learningModes: string[]; city: string } | null;
    };

/**
 * Group rows by key, counting distinct tutors — a tutor listing one subject at
 * two levels is still one tutor. The first spelling of a name wins; on the
 * live data no slug carries two.
 */
function tally<T extends { tutorId: string }>(
  rows: readonly T[],
  key: (row: T) => string,
  name: (row: T) => string,
): Array<{ row: T; name: string; tutors: number }> {
  const groups = new Map<string, { row: T; name: string; ids: Set<string> }>();
  for (const row of rows) {
    const k = key(row);
    const group = groups.get(k) ?? { row, name: name(row), ids: new Set<string>() };
    group.ids.add(row.tutorId);
    groups.set(k, group);
  }
  return [...groups.values()].map((group) => ({ row: group.row, name: group.name, tutors: group.ids.size }));
}

export async function loadRequestDesk(studentId: string): Promise<RequestDesk> {
  const now = Date.now();

  try {
    const [requests, subjectRows, cityRows, profile] = await Promise.all([
      prisma.studentRequest.findMany({
        where: { studentId },
        orderBy: { createdAt: "desc" },
        take: REQUEST_CAP,
        select: {
          id: true,
          subjectName: true,
          curriculum: true,
          grade: true,
          mode: true,
          cityName: true,
          areaName: true,
          urgency: true,
          budgetBand: true,
          status: true,
          closeReason: true,
          createdAt: true,
          _count: { select: { proposals: true } },
        },
      }),
      prisma.tutorSubject.findMany({
        where: REACHABLE_SUBJECT,
        select: { tutorId: true, curriculum: true, subjectSlug: true, subjectName: true },
      }),
      prisma.tutorLocation.findMany({
        where: IN_PERSON_LOCATION,
        select: { tutorId: true, citySlug: true, cityName: true },
      }),
      prisma.studentProfile.findUnique({
        where: { userId: studentId },
        select: { curriculum: true, grade: true, learningModes: true, city: true },
      }),
    ]);

    // A BOTH-tagged row counts under IB and under IGCSE — the same wildcard
    // `matchOpenRequests` applies, so the form offers what matching would reach.
    const offered = FAMILY_CURRICULA.flatMap((curriculum) =>
      subjectRows
        .filter((row) => row.curriculum === curriculum || row.curriculum === "BOTH")
        .map((row) => ({ ...row, curriculum })),
    );

    const subjects = tally(
      offered,
      (row) => `${row.curriculum} ${row.subjectSlug}`,
      (row) => row.subjectName,
    )
      .map(({ row, name, tutors }) => ({ curriculum: row.curriculum, slug: row.subjectSlug, name, tutors }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const cities = tally(
      cityRows,
      (row) => row.citySlug,
      (row) => row.cityName,
    )
      .map(({ row, name, tutors }) => ({ slug: row.citySlug, name, tutors }))
      .sort((a, b) => b.tutors - a.tutors || a.name.localeCompare(b.name));

    return {
      state: "ready",
      now,
      requests: requests.map(({ _count, ...row }) => ({ ...row, proposals: _count.proposals })),
      subjects,
      cities,
      profile,
    };
  } catch (error) {
    // By code only. A database that is merely down keeps throwing: "you have
    // asked for nothing" is a claim, and the wrong one to make about a family
    // whose request is sitting in the table.
    if (isMissingSchema(error)) return { state: "not-migrated", now };
    throw error;
  }
}

/** A request as the family is about to post it: what matching reads, before it has an id. */
export type AskedRequest = Omit<OpenRequest, "id" | "createdAt" | "student">;

/**
 * How many tutors' feeds would show this request right now.
 *
 * Asked of `matchOpenRequests` itself, over the same rows `tutorContext`
 * builds a tutor from, rather than described. The form's per-subject count
 * cannot be the answer: it does not know the family's mode or city, and the
 * matcher also wants an online offer for an online request and the city, in
 * person. Only running the matcher says who actually sees it.
 *
 * The slug is compared without case because the matcher compares it that way.
 */
export async function audienceOf(request: AskedRequest): Promise<number> {
  const tutors = await prisma.tutor.findMany({
    where: {
      ...REACHABLE_TUTOR,
      subjects: { some: { subjectSlug: { equals: request.subjectSlug, mode: "insensitive" } } },
    },
    select: {
      id: true,
      verified: true,
      status: true,
      approved: true,
      acceptingStudents: true,
      subjects: { select: { subjectSlug: true, curriculum: true } },
      curriculums: { select: { curriculum: true } },
      locations: {
        where: { isActive: true },
        select: {
          citySlug: true,
          onlineTutoringAvailable: true,
          homeTutoringAvailable: true,
          hybridTutoringAvailable: true,
        },
      },
    },
  });

  // Matching never reads the family's details; masking drops them. Empty is enough.
  const asked: OpenRequest = { ...request, id: "", createdAt: new Date(), student: { name: "", email: "", phone: "" } };
  return tutors.filter(
    ({ id, ...rows }) => matchOpenRequests(matchableTutor({ tutorId: id, ...rows }), [asked]).requests.length > 0,
  ).length;
}
