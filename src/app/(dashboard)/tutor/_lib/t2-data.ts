import "server-only";

/**
 * T2 work supply — every read the four surfaces make.
 *
 * ## Why `StudentRequest` and `TutorProposal` are read with raw SQL
 *
 * These reads were written before `database/migrations/teacher/001-…sql` was
 * applied, when neither table had a Prisma model. Both have one now; the SQL
 * stayed because each read is a single statement and rewriting it would change
 * no behaviour.
 *
 * An environment that is behind still degrades instead of failing: every read
 * catches the missing table or column BY CODE through `missingSchema` and
 * returns `{ state: "not-migrated" }`, which the surfaces render as
 * `<NotMigrated/>` — not a 500, and not a fake empty state.
 *
 * The rows come from `student/requests/actions.ts`, the one writer. It
 * validates against `MODES` and `URGENCIES` below, so it cannot write a row
 * this feed would drop.
 *
 * ## Scoping
 *
 * Every query in this file is filtered by the signed-in tutor's own id,
 * resolved from the session by `tutorContext()`. No function here takes an id
 * from a URL. The ones that act on a single row (`proposalOfMine`,
 * `demoOfMine`) take the url id AND the viewer, and a row belonging to another
 * tutor is indistinguishable from one that does not exist.
 */

import { cache } from "react";
import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { getServerUser } from "@/lib/auth/server";
import {
  matchOpenRequests,
  type MatchVerdict,
  type MatchableTutor,
  type OpenRequest,
  type RequestUrgency,
  type StudentContact,
  type TeachingMode,
} from "@/lib/tutor/request-matching";
import {
  STATE_LABELS,
  canSendProposal,
  type Proposal,
  type ProposalState,
} from "@/lib/tutor/proposal-state";
import {
  applicationGaps,
  matchableTutor,
  missingSchema,
  type ApplicantProfile,
} from "./t2-rules";

/** A loader either has data or is waiting on the migration. Never a throw. */
export type NotMigrated = { state: "not-migrated"; what: "table" | "column" };

/* ────────────────────────────────────────────────────────────────────────────
 * Who is asking
 * ──────────────────────────────────────────────────────────────────────────── */

export type TutorContext = {
  /** `Tutor.id` — what the proposal and profile tables key on. */
  tutorId: string;
  /** `User.id` — what `DemoBooking.tutorId` keys on. They are NOT the same id. */
  userId: string;
  displayName: string;
  verified: boolean;
  /** `Tutor.acceptingStudents`, or null when that column does not exist yet. */
  duty: boolean | null;
  matchable: MatchableTutor;
  applicant: ApplicantProfile;
  /** Sentences naming what is still missing before a one-click apply works. */
  applyGaps: string[];
};

/**
 * The signed-in tutor, or null.
 *
 * Null covers signed out, signed in as a student, and signed in as a tutor who
 * has not been given a `Tutor` row yet — three different states, all of which
 * mean "there is no work supply to show", and each of which the surfaces
 * explain in their own words.
 */
export const tutorContext = cache(async (): Promise<TutorContext | null> => {
  const user = await getServerUser();
  if (!user || user.accountType !== "tutor") return null;

  const tutor = await prisma.tutor.findFirst({
    where: { userId: user.id, deletedAt: null },
    select: {
      id: true,
      displayName: true,
      verified: true,
      status: true,
      approved: true,
      phone: true,
      headline: true,
      experienceYears: true,
      subjects: { select: { subjectSlug: true, curriculum: true } },
      curriculums: { select: { curriculum: true } },
      locations: {
        where: { isActive: true },
        select: {
          citySlug: true,
          cityName: true,
          onlineTutoringAvailable: true,
          homeTutoringAvailable: true,
          hybridTutoringAvailable: true,
        },
        orderBy: { priority: "desc" },
      },
    },
  });
  if (!tutor) return null;

  const applicant: ApplicantProfile = {
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    phone: tutor.phone,
    city: tutor.locations[0]?.cityName ?? null,
    experienceYears: tutor.experienceYears,
    headline: tutor.headline,
    // The resume lives in the asset library behind a signed URL (T1's job).
    // Null here means the admin desk opens the tutor's profile instead of a
    // file, which is what they would do for a known tutor anyway.
    resumeUrl: null,
  };

  // Read once. Two awaits of the same column is two round trips to a database
  // whose pool is capped at one connection per process.
  const duty = await readDuty(tutor.id);

  return {
    tutorId: tutor.id,
    userId: user.id,
    displayName: tutor.displayName,
    verified: tutor.verified,
    duty,
    matchable: matchableTutor({
      tutorId: tutor.id,
      verified: tutor.verified,
      status: tutor.status,
      approved: tutor.approved,
      acceptingStudents: duty,
      subjects: tutor.subjects,
      curriculums: tutor.curriculums,
      locations: tutor.locations,
    }),
    applicant,
    applyGaps: applicationGaps(applicant),
  };
});

/**
 * `Tutor.acceptingStudents`, or null when the column is not there yet.
 *
 * Null is not false. See `matchableTutor`: a tutor whose duty column does not
 * exist is on duty, because the column defaults to true the moment it appears.
 */
async function readDuty(tutorId: string): Promise<boolean | null> {
  try {
    const rows = await prisma.$queryRaw<Array<{ acceptingStudents: boolean }>>`
      SELECT "acceptingStudents" FROM "Tutor" WHERE "id" = ${tutorId}
    `;
    return rows[0]?.acceptingStudents ?? null;
  } catch (error) {
    if (missingSchema(error)) return null;
    throw error;
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * Requests in my subjects
 * ──────────────────────────────────────────────────────────────────────────── */

export type FeedEntry = {
  /** Masked. There is no contact detail on this object — see request-matching.ts. */
  request: MatchVerdict["requests"][number];
  /** Null when this tutor may still pitch; a sentence when they may not. */
  blockedReason: string | null;
};

export type RequestFeed = NotMigrated | { state: "ready"; verdict: MatchVerdict; entries: FeedEntry[] };

type RequestRow = {
  id: string;
  subjectSlug: string;
  subjectName: string;
  curriculum: string;
  citySlug: string | null;
  areaName: string | null;
  mode: string;
  grade: string;
  budgetBand: string | null;
  urgency: string;
  createdAt: Date;
  studentFirstName: string | null;
  studentLastName: string | null;
  studentEmail: string;
};

/**
 * The values this feed keeps, and therefore the only values the writer may
 * store. Exported for that writer: a request outside them is a family waiting
 * on tutors the filter below makes sure never see it.
 */
export const MODES: ReadonlySet<string> = new Set<TeachingMode>(["online", "home", "hybrid"]);
export const URGENCIES: ReadonlySet<string> = new Set<RequestUrgency>(["immediate", "this-week", "flexible"]);

/**
 * Open requests, matched and masked.
 *
 * The query joins `User` for the student's name because `maskRequest` needs an
 * `OpenRequest` to strip — that is the module's only door, and it is the point:
 * the contact details exist for the microseconds between this query and
 * `matchOpenRequests`, inside one server function, and the masked rows are the
 * only thing that reaches a component. `StudentRequest` holds no copy of them,
 * so there is exactly one place they can come from.
 *
 * `User` has no phone column — a phone is collected when the family accepts a
 * proposal, not when they post a request — so the contact carries an empty
 * one. Nothing reads it: masking drops the whole object.
 */
export const requestFeed = cache(async (ctx: TutorContext): Promise<RequestFeed> => {
  const open = await readOpenRequests(null);
  if (!Array.isArray(open)) return open;

  const verdict = matchOpenRequests(ctx.matchable, open);

  // Only this tutor's own proposals, and only for the requests on screen, so
  // the composer is disabled with the real reason rather than failing on send.
  const mine = await myProposals(ctx.tutorId, verdict.requests.map((r) => r.id));
  if (mine.state === "not-migrated") return mine;

  const entries: FeedEntry[] = verdict.requests.map((request) => {
    const allowed = canSendProposal({
      tutorId: ctx.tutorId,
      requestId: request.id,
      existing: mine.proposals,
    });
    return { request, blockedReason: allowed.ok ? null : allowed.reason };
  });

  return { state: "ready", verdict, entries };
});

/**
 * Is this one request open AND in this tutor's feed right now?
 *
 * The send path's check, through the same matcher as the feed. "Open" alone let
 * a tutor whose profile is paused or unapproved, who marked themselves full, or
 * who does not teach the subject pitch to any request whose id they held.
 */
export async function requestInMyFeed(
  ctx: TutorContext,
  requestId: string,
): Promise<NotMigrated | { state: "ready"; verdict: MatchVerdict }> {
  const open = await readOpenRequests(requestId);
  if (!Array.isArray(open)) return open;
  return { state: "ready", verdict: matchOpenRequests(ctx.matchable, open) };
}

/** Open requests with their contact details, newest first; `only` narrows to one id. */
async function readOpenRequests(only: string | null): Promise<OpenRequest[] | NotMigrated> {
  let rows: RequestRow[];
  try {
    rows = await prisma.$queryRaw<RequestRow[]>`
      SELECT r."id", r."subjectSlug", r."subjectName", r."curriculum", r."citySlug",
             r."areaName", r."mode", r."grade", r."budgetBand", r."urgency", r."createdAt",
             u."firstName" AS "studentFirstName", u."lastName" AS "studentLastName",
             u."email" AS "studentEmail"
      FROM "StudentRequest" r
      JOIN "User" u ON u."id" = r."studentId"
      WHERE r."status" = 'open' ${only === null ? Prisma.empty : Prisma.sql`AND r."id" = ${only}`}
      ORDER BY r."createdAt" DESC
      LIMIT 200
    `;
  } catch (error) {
    const gap = missingSchema(error);
    if (gap) return { state: "not-migrated", what: gap };
    throw error;
  }

  return rows
    // A row with an unknown mode or urgency is dropped rather than coerced: a
    // coerced "online" would show a tutor a request they cannot teach, and the
    // CHECK constraints mean this can only happen on a hand-edited row.
    .filter((row) => MODES.has(row.mode) && URGENCIES.has(row.urgency))
    .map((row) => ({
      id: row.id,
      subjectSlug: row.subjectSlug,
      subjectName: row.subjectName,
      curriculum: row.curriculum,
      citySlug: row.citySlug,
      areaName: row.areaName,
      mode: row.mode as TeachingMode,
      grade: row.grade,
      budgetBand: row.budgetBand,
      urgency: row.urgency as RequestUrgency,
      createdAt: row.createdAt,
      student: {
        name: [row.studentFirstName, row.studentLastName].filter(Boolean).join(" ").trim(),
        email: row.studentEmail,
        phone: "",
      },
    }));
}

/* ────────────────────────────────────────────────────────────────────────────
 * Proposals sent
 * ──────────────────────────────────────────────────────────────────────────── */

export type ProposalView = {
  proposal: Proposal;
  stateLabel: string;
  subjectName: string;
  grade: string;
  areaName: string | null;
  pitch: string;
  /** A fixed-scale string straight from Decimal(12,2). Rendered, never parsed. */
  rate: string | null;
  currency: string;
  slots: Date[];
  sentAt: Date;
  viewedAt: Date | null;
  repliedAt: Date | null;
  /** The family's details. Null on every proposal they have not booked — see `contactOf`. */
  contact: StudentContact | null;
};

export type ProposalsView = NotMigrated | { state: "ready"; proposals: ProposalView[] };

type ProposalRow = {
  id: string;
  requestId: string;
  tutorId: string;
  state: string;
  declineReason: string | null;
  pitch: string;
  rate: string | null;
  currency: string;
  slots: Date[];
  sentAt: Date;
  viewedAt: Date | null;
  repliedAt: Date | null;
  closedAt: Date | null;
  subjectName: string | null;
  grade: string | null;
  areaName: string | null;
  contactFirstName: string | null;
  contactLastName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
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

/**
 * Rebuild `Proposal` objects for `canSendProposal` / `canTransition`.
 *
 * `history` is reconstructed from the stamped columns rather than stored as a
 * list, because those columns are what the family's side writes. An unknown
 * `state` is dropped, not defaulted: a row defaulted to "sent" would let a
 * tutor re-pitch a family who had already declined them.
 *
 * The contact columns are `CASE`d on `booked` in the SQL itself, so a family's
 * email and phone never leave the database for a pitch they have not taken.
 * Booking is the acceptance `unmaskRequest` checked when it was made, in
 * `student/tutors/actions.ts`. The phone is `StudentProfile`'s, the one the
 * booking note quoted, because `User` has none.
 */
export async function myProposals(
  tutorId: string,
  requestIds?: string[],
): Promise<NotMigrated | { state: "ready"; proposals: Proposal[]; rows: ProposalRow[] }> {
  let rows: ProposalRow[];
  try {
    rows =
      requestIds && requestIds.length === 0
        ? []
        : await prisma.$queryRaw<ProposalRow[]>`
            SELECT p."id", p."requestId", p."tutorId", p."state", p."declineReason", p."pitch",
                   p."rate"::text AS "rate", p."currency", p."slots", p."sentAt", p."viewedAt",
                   p."repliedAt", p."closedAt",
                   r."subjectName", r."grade", r."areaName",
                   CASE WHEN p."state" = 'booked' THEN u."firstName" END AS "contactFirstName",
                   CASE WHEN p."state" = 'booked' THEN u."lastName" END AS "contactLastName",
                   CASE WHEN p."state" = 'booked' THEN u."email" END AS "contactEmail",
                   CASE WHEN p."state" = 'booked' THEN sp."phone" END AS "contactPhone"
            FROM "TutorProposal" p
            LEFT JOIN "StudentRequest" r ON r."id" = p."requestId"
            LEFT JOIN "User" u ON u."id" = r."studentId"
            LEFT JOIN "StudentProfile" sp ON sp."userId" = r."studentId"
            WHERE p."tutorId" = ${tutorId}
            ORDER BY p."sentAt" DESC
            LIMIT 200
          `;
  } catch (error) {
    const gap = missingSchema(error);
    if (gap) return { state: "not-migrated", what: gap };
    throw error;
  }

  const kept = rows.filter((row) => STATES.has(row.state));
  const wanted = requestIds ? new Set(requestIds) : null;

  return {
    state: "ready",
    rows: kept,
    proposals: kept
      .filter((row) => !wanted || wanted.has(row.requestId))
      .map((row) => toProposal(row)),
  };
}

function toProposal(row: ProposalRow): Proposal {
  const state = row.state as ProposalState;
  const history: Array<{ state: ProposalState; at: Date }> = [{ state: "sent", at: row.sentAt }];
  if (row.viewedAt) history.push({ state: "viewed", at: row.viewedAt });
  if (row.repliedAt) history.push({ state: "replied", at: row.repliedAt });
  if (row.closedAt && state !== "sent") history.push({ state, at: row.closedAt });

  return {
    id: row.id,
    requestId: row.requestId,
    tutorId: row.tutorId,
    state,
    declineReason: row.declineReason,
    history,
  };
}

/**
 * The family, on a booked proposal and on nothing else.
 *
 * The SQL already nulls these columns for every other state. This is the
 * second lock, so an edit to that query cannot put a family's number on a
 * pitch they never accepted. The name falls back to the email exactly as the
 * booking note's does, so the tutor reads the same person in both places.
 */
function contactOf(row: ProposalRow): StudentContact | null {
  if (row.state !== "booked" || !row.contactEmail) return null;
  return {
    name: [row.contactFirstName, row.contactLastName].filter(Boolean).join(" ").trim() || row.contactEmail,
    email: row.contactEmail,
    phone: row.contactPhone ?? "",
  };
}

/** Every proposal this tutor has sent, newest first. */
export const proposalsSent = cache(async (ctx: TutorContext): Promise<ProposalsView> => {
  const loaded = await myProposals(ctx.tutorId);
  if (loaded.state === "not-migrated") return loaded;

  return {
    state: "ready",
    proposals: loaded.rows.map((row) => ({
      proposal: toProposal(row),
      stateLabel: STATE_LABELS[row.state as ProposalState],
      subjectName: row.subjectName ?? "Request withdrawn",
      grade: row.grade ?? "—",
      areaName: row.areaName,
      pitch: row.pitch,
      rate: row.rate,
      currency: row.currency,
      slots: row.slots ?? [],
      sentAt: row.sentAt,
      viewedAt: row.viewedAt,
      repliedAt: row.repliedAt,
      contact: contactOf(row),
    })),
  };
});

/* ────────────────────────────────────────────────────────────────────────────
 * Demo requests
 * ──────────────────────────────────────────────────────────────────────────── */

export type DemoRow = {
  id: string;
  subject: string;
  scheduledAt: Date;
  status: string;
  notes: string | null;
  askedAt: Date;
  studentName: string;
  meetLink: string | null;
};

/**
 * A `DemoRequest` with no `DemoBooking` behind it.
 *
 * `DemoRequest.tutorId` is a `Tutor` id. `DemoBooking.tutorId` is a `User`
 * id. That is not a typo in either table and it is the reason this row exists
 * separately from `DemoRow`.
 */
export type DemoAskRow = {
  /** `DemoRequest.id`. NOT a booking id — the two are not interchangeable. */
  id: string;
  subject: string;
  /** What the family asked for. There is no booking, so nothing is scheduled. */
  preferredAt: Date;
  notes: string | null;
  askedAt: Date;
  studentName: string;
};

/**
 * Demos waiting on an answer, the ones already accepted, and the asks that
 * never became bookings at all.
 *
 * `DemoBooking.tutorId` is a `User` id, not a `Tutor` id — the two tables
 * disagree on purpose and mixing them up shows a tutor somebody else's
 * classes. Scoped by `ctx.userId`.
 *
 * ## Why `unbooked` is read at all
 *
 * `backend/src/modules/bookings/bookings.service.ts` writes a `DemoRequest`
 * for every demo a family asks for, and a `DemoBooking` **only when the tutor
 * already has a login** (`Tutor.userId`). A tutor who was given their login
 * after a request arrived therefore has real families waiting in a table no
 * tutor surface read — invisible, with no empty state to explain it, because
 * the queue above is keyed on bookings that were never created. The admin
 * `demo-bookings` desk reads them; the tutor could not.
 *
 * They are kept as their own list rather than folded into `waiting`: Accept,
 * Decline and Another time all `PATCH` a booking through the backend, and an
 * ask has no booking to patch. The repair is `scheduleDemoAskAction`, which
 * creates the missing booking and links it.
 */
export const demoQueue = cache(
  async (ctx: TutorContext): Promise<{ waiting: DemoRow[]; upcoming: DemoRow[]; unbooked: DemoAskRow[] }> => {
    const [rows, asks] = await Promise.all([
      prisma.demoBooking.findMany({
        where: { tutorId: ctx.userId, status: { in: ["requested", "confirmed"] } },
        orderBy: { scheduledAt: "asc" },
        take: 100,
        select: {
          id: true,
          subject: true,
          scheduledAt: true,
          status: true,
          notes: true,
          createdAt: true,
          meetLink: true,
          student: { select: { firstName: true, lastName: true, email: true } },
        },
      }),
      // Soft, by code only: `DemoRequest` is older than the dashboard and an
      // environment without it must read "nothing waiting", not 500.
      prisma.demoRequest
        .findMany({
          where: {
            tutorId: ctx.tutorId,
            demoBookingId: null,
            status: { in: ["new", "contacted"] },
            // A student this tutor blocked stays with the admin desk. The
            // backend books no demo across a block, so the ask lands in this
            // list instead, and its subject and notes are the blocked
            // student's own words. `UserBlock` is keyed on the User id.
            student: { blocksReceived: { none: { blockerId: ctx.userId } } },
          },
          orderBy: { createdAt: "asc" },
          take: 50,
          select: {
            id: true,
            subject: true,
            preferredAt: true,
            notes: true,
            createdAt: true,
            // No email: an ask is never accepted, so it is never shown.
            student: { select: { firstName: true, lastName: true } },
          },
        })
        .catch((error: unknown) => {
          if (missingSchema(error)) return [];
          throw error;
        }),
    ]);

    const shaped = rows.map((row) => ({
      id: row.id,
      subject: row.subject,
      scheduledAt: row.scheduledAt,
      status: String(row.status),
      notes: row.notes,
      askedAt: row.createdAt,
      // A nameless account's email shows only once the tutor has accepted
      // (Decision 6, as `ACCEPTED_DEMO` in bookings.service.ts).
      studentName:
        [row.student.firstName, row.student.lastName].filter(Boolean).join(" ").trim() ||
        (String(row.status) === "confirmed" ? row.student.email : "Student"),
      meetLink: row.meetLink,
    }));

    return {
      waiting: shaped.filter((row) => row.status === "requested"),
      upcoming: shaped.filter((row) => row.status === "confirmed"),
      unbooked: asks.map((row) => ({
        id: row.id,
        subject: row.subject,
        preferredAt: row.preferredAt,
        notes: row.notes,
        askedAt: row.createdAt,
        studentName: [row.student.firstName, row.student.lastName].filter(Boolean).join(" ").trim() || "Student",
      })),
    };
  },
);

/* ────────────────────────────────────────────────────────────────────────────
 * Job board
 * ──────────────────────────────────────────────────────────────────────────── */

export type RoleRow = {
  id: string;
  slug: string;
  title: string;
  department: string;
  location: string;
  employmentType: string;
  workMode: string | null;
  summary: string | null;
  closesAt: Date | null;
  /** When this tutor already applied. One click, once. */
  appliedAt: Date | null;
};

/**
 * The live roles, with this tutor's own applications folded in.
 *
 * Applications are matched on email because `JobApplication` has no tutor
 * column — it is the public form's table and predates the dashboard. The row
 * this lane writes also stamps `answersJson.tutorId`, so the admin desk can
 * still tell a known tutor from a cold applicant.
 */
export const jobBoard = cache(async (ctx: TutorContext): Promise<RoleRow[]> => {
  const now = new Date();
  const [jobs, applications] = await Promise.all([
    prisma.job.findMany({
      where: { status: "published", OR: [{ closesAt: null }, { closesAt: { gte: now } }] },
      orderBy: [{ sortOrder: "asc" }, { publishedAt: "desc" }],
      take: 100,
      select: {
        id: true,
        slug: true,
        title: true,
        department: true,
        location: true,
        employmentType: true,
        workMode: true,
        summary: true,
        closesAt: true,
      },
    }),
    ctx.applicant.email
      ? prisma.jobApplication.findMany({
          where: { email: ctx.applicant.email },
          select: { jobId: true, createdAt: true },
        })
      : Promise.resolve([]),
  ]);

  const appliedAt = new Map<string, Date>();
  for (const row of applications) {
    if (!row.jobId) continue;
    const seen = appliedAt.get(row.jobId);
    if (!seen || row.createdAt > seen) appliedAt.set(row.jobId, row.createdAt);
  }

  return jobs.map((job) => ({ ...job, appliedAt: appliedAt.get(job.id) ?? null }));
});

/* ────────────────────────────────────────────────────────────────────────────
 * The counts on the tab strip
 * ──────────────────────────────────────────────────────────────────────────── */

export type WorkCounts = { requests: number | null; proposals: number | null; demos: number; roles: number };

/**
 * One number per tab. `null` means "waiting on the migration" and renders as
 * nothing rather than as a confident zero — a zero a tutor believes is worse
 * than no number at all.
 */
export const workCounts = cache(async (ctx: TutorContext): Promise<WorkCounts> => {
  const [feed, proposals, demos, roles] = await Promise.all([
    requestFeed(ctx),
    proposalsSent(ctx),
    demoQueue(ctx),
    jobBoard(ctx),
  ]);

  return {
    requests: feed.state === "ready" ? feed.entries.filter((e) => !e.blockedReason).length : null,
    proposals:
      proposals.state === "ready"
        ? proposals.proposals.filter((p) => !["booked", "declined", "withdrawn", "expired"].includes(p.proposal.state))
            .length
        : null,
    // Both are a family waiting on this tutor, so both count. A badge that
    // counted only the bookings would read "0" with three asks on the page.
    demos: demos.waiting.length + demos.unbooked.length,
    roles: roles.filter((role) => !role.appliedAt).length,
  };
});
