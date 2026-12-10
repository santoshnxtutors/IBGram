import "server-only";

/**
 * Every read behind the T5 surfaces.
 *
 * Two rules hold this file together.
 *
 * **One scoping call.** The roster, the per-student record and the broadcast
 * audience all come out of `loadRoster()`, which is the only place that queries
 * by `tutorId` and the only place that calls `rosterFor()`. A second loader
 * would be a second chance to forget the scope, and the defect that would hide
 * there — a tutor reading another tutor's student — is the worst one available
 * in this lane.
 *
 * **A missing table is a sentence, not a 500.** Caught by CODE (P2021 /
 * P2022 / 42P01 / 42703), never by message text, and every read degrades to an
 * empty result with `missing` set so the surface can say "the migration has not
 * run". Matching on wording is how an unrelated error gets swallowed and reads
 * as a clean, empty page.
 */

import { cache } from "react";
import type { Prisma } from "@prisma/client";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { add, formatMoney, toMoney, zero } from "@/lib/money/decimal";
import { CHANNELS, EVENTS, type Channel } from "@/lib/notifications/types";
import { PARENT_ROLES, normaliseRole } from "@/lib/student/family";
import { rosterFor, studentFor, type RosterEntry, type RosterStudent } from "@/lib/tutor/roster-scope";
import { tutorStanding, type Standing } from "@/lib/tutor/standing";
import { computeQualityScore, type QualityInputs, type Tally } from "@/lib/tutors/quality-score";
import { loadQualityInputs } from "@/lib/quality/inputs";

import {
  attendanceTrack,
  averageMark,
  parentConsentFor,
  relationshipFor,
  weeklyDigest,
  PARENT_CONTACT_CONSENT_KINDS,
  type DigestLine,
  type NotificationRow,
} from "./t5-view";
import { phase14Ready } from "./phase14";

/* -------------------------------------------------------------------------- */
/* Degrading, by code                                                         */
/* -------------------------------------------------------------------------- */

/** Prisma / Postgres "that table or column is not here". Matched by code only. */
export function isMissingSchema(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2021" || code === "P2022" || code === "42P01" || code === "42703") return true;
  const cause = (error as { cause?: unknown }).cause;
  return Boolean(cause && cause !== error && isMissingSchema(cause));
}

/**
 * Run a read, and hand back the fallback when the table is not there.
 *
 * Every call site passes its own fallback rather than sharing one, so a page
 * that loses its register still renders its classes. A bare `Promise.all`
 * would take the whole surface down for one unmigrated table — the failure
 * mode this codebase has already been bitten by on the admin console.
 */
async function soft<T>(run: () => Promise<T>, fallback: T, flag: { missing: boolean }): Promise<T> {
  try {
    return await run();
  } catch (caught) {
    if (isMissingSchema(caught)) {
      flag.missing = true;
      return fallback;
    }
    throw caught;
  }
}

/* -------------------------------------------------------------------------- */
/* Who is asking                                                              */
/* -------------------------------------------------------------------------- */

export type TutorViewer = {
  userId: string;
  tutorId: string;
  slug: string;
  displayName: string;
  currency: string;
};

/**
 * The signed-in tutor, resolved once per request.
 *
 * `cache()` because four of these surfaces call it and `getServerUser()` is a
 * round trip to the auth backend. Null means "signed in but not a tutor" — the
 * `(dashboard)` layout has already turned anonymous visitors away, so the only
 * remaining case is a student or a staff account on a /tutor URL.
 */
export const currentTutor = cache(async (): Promise<TutorViewer | null> => {
  const user = await getServerUser();
  if (!user) return null;

  const tutor = await prisma.tutor
    .findFirst({
      where: { userId: user.id, deletedAt: null },
      select: { id: true, slug: true, displayName: true, currency: true },
    })
    .catch((caught: unknown) => {
      if (isMissingSchema(caught)) return null;
      throw caught;
    });
  if (!tutor) return null;

  return {
    userId: user.id,
    tutorId: tutor.id,
    slug: tutor.slug,
    displayName: tutor.displayName,
    currency: tutor.currency,
  };
});

/* -------------------------------------------------------------------------- */
/* The roster                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * How far back the roster reads.
 *
 * ponytail: one bounded query and a roll-up in memory, rather than six
 * `groupBy`s. A tutor with more than 800 classes behind them loses the oldest
 * from their *counts*, not from their roster — swap this for per-student
 * aggregates when somebody actually crosses it.
 */
const SESSION_WINDOW = 800;

export type RosterExtras = {
  attendance: Tally;
  mark: { value: number; count: number } | null;
  lastMessageAt: Date | null;
  /** The chat thread with this student, or null when none has been opened. */
  conversationId: string | null;
  subjects: string[];
  classesTaught: number;
  /**
   * When operations assigned this student, from `TuitionPackage.assignedAt`.
   *
   * Null means the student bought the package themselves, or there is no
   * package at all. The `assignmentNote` beside it in the schema is NOT read
   * here: it is an operator's own reasoning, written for the finance and
   * safeguarding record, and nothing has decided it is for the tutor's eyes.
   */
  assignedAt: Date | null;
  /**
   * The live packages behind this student, rolled up.
   *
   * `sessionsRemaining` on its own was not enough to answer the two questions a
   * tutor actually has about an assignment — how far through it am I, and when
   * does it run out. "8 left" is the same number on a 20-session package half
   * taught and on an 8-session one not started.
   *
   * Null when there is no live package: the student is on the roster because
   * they have classes, and a 0/0 would read as an exhausted package rather than
   * as no package at all.
   */
  pack: PackageRollUp | null;
};

/**
 * Every live `TuitionPackage` this tutor holds for one student, as one figure
 * each. Summed across packages because a student can hold two at once, and the
 * period is the widest span they cover.
 */
export type PackageRollUp = {
  used: number;
  total: number;
  /**
   * What is still to teach — NOT `total - used`.
   *
   * Clamped at zero per package before being summed, which is the same figure
   * `sessionsRemaining` carries. An over-delivered package (a correction that
   * pushed `sessionsUsed` past `sessionsTotal`) would otherwise contribute a
   * negative, and "−2 left" beside a second package would understate what the
   * tutor still owes the family.
   */
  left: number;
  /** How many packages this rolls up. Two is worth saying on the page. */
  count: number;
  /** The earliest start, and the latest expiry. Null expiry = no end date set. */
  startsAt: Date;
  expiresAt: Date | null;
};

export type RosterRow = RosterEntry & RosterExtras;

export type RosterLoad = {
  viewer: TutorViewer;
  rows: RosterRow[];
  /** The subjects that appear on the roster, for the broadcast filter. */
  subjects: string[];
  missing: boolean;
};

type Person = { id: string; firstName: string | null; lastName: string | null; email: string };

function nameOf(user: { firstName: string | null; lastName: string | null; email: string }): string {
  return [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.email;
}

type RosterInternal = RosterLoad & { source: RosterStudent[] };

/**
 * Everything the roster, the record page and the broadcast audience are built
 * from — scoped once, here.
 *
 * `cache()` so a page that renders the roster and then reads one student out of
 * it does not run the queries twice.
 */
const loadRosterInternal = cache(async (): Promise<RosterInternal | null> => {
  const viewer = await currentTutor();
  if (!viewer) return null;

  const flag = { missing: false };
  const now = Date.now();

  const [sessions, packages, conversations] = await Promise.all([
    soft(
      () =>
        prisma.teachingSession.findMany({
          where: { tutorId: viewer.tutorId, studentId: { not: null } },
          orderBy: { scheduledAt: "desc" },
          take: SESSION_WINDOW,
          select: {
            id: true,
            studentId: true,
            subject: true,
            scheduledAt: true,
            status: true,
            student: { select: { id: true, firstName: true, lastName: true, email: true } },
            attendance: { select: { status: true, role: true } },
            lessonNotes: { where: { tutorId: viewer.tutorId }, select: { studentRating: true } },
          },
        }),
      [],
      flag,
    ),
    soft(
      () =>
        prisma.tuitionPackage.findMany({
          where: { tutorId: viewer.tutorId, status: "active" },
          select: {
            studentId: true,
            sessionsTotal: true,
            sessionsUsed: true,
            subject: true,
            assignedAt: true,
            startsAt: true,
            expiresAt: true,
            student: { select: { id: true, firstName: true, lastName: true, email: true } },
          },
        }),
      [],
      flag,
    ),
    soft(
      () =>
        prisma.conversation.findMany({
          where: { tutorId: viewer.userId },
          select: { id: true, studentId: true, lastMessageAt: true },
        }),
      [],
      flag,
    ),
  ]);

  // ---- roll the sessions up per student --------------------------------
  type Build = {
    student: Person;
    subjects: string[];
    marks: Array<number | null>;
    attendance: Array<{ status: string }>;
    lastSessionAt: Date | null;
    nextSessionAt: Date | null;
    classesTaught: number;
  };
  const byStudent = new Map<string, Build>();

  for (const row of sessions) {
    if (!row.student || !row.studentId) continue;
    const build: Build =
      byStudent.get(row.studentId) ??
      {
        student: row.student,
        subjects: [],
        marks: [],
        attendance: [],
        lastSessionAt: null,
        nextSessionAt: null,
        classesTaught: 0,
      };

    if (row.subject && !build.subjects.includes(row.subject)) build.subjects.push(row.subject);
    for (const note of row.lessonNotes) build.marks.push(note.studentRating);
    for (const mark of row.attendance) if (mark.role === "student") build.attendance.push({ status: mark.status });

    const at = row.scheduledAt.getTime();
    if (row.status === "completed") build.classesTaught += 1;
    if (at >= now && row.status === "scheduled") {
      if (!build.nextSessionAt || at < build.nextSessionAt.getTime()) build.nextSessionAt = row.scheduledAt;
    } else if (!build.lastSessionAt || at > build.lastSessionAt.getTime()) {
      build.lastSessionAt = row.scheduledAt;
    }

    byStudent.set(row.studentId, build);
  }

  // ---- sessions remaining, from live packages ---------------------------
  const remaining = new Map<string, number>();
  const packageSubject = new Map<string, string>();
  const assignedAt = new Map<string, Date>();
  const rollUp = new Map<string, PackageRollUp>();
  for (const pack of packages) {
    if (!pack.studentId) continue;
    const left = Math.max(0, pack.sessionsTotal - pack.sessionsUsed);
    remaining.set(pack.studentId, (remaining.get(pack.studentId) ?? 0) + left);

    // Used and total, and the widest period the live packages cover.
    const seen = rollUp.get(pack.studentId);
    if (!seen) {
      rollUp.set(pack.studentId, {
        used: pack.sessionsUsed,
        total: pack.sessionsTotal,
        left,
        count: 1,
        startsAt: pack.startsAt,
        expiresAt: pack.expiresAt,
      });
    } else {
      seen.used += pack.sessionsUsed;
      seen.total += pack.sessionsTotal;
      seen.left += left;
      seen.count += 1;
      if (pack.startsAt < seen.startsAt) seen.startsAt = pack.startsAt;
      // A package with no end date makes the whole roll-up open-ended. Once
      // null, it stays null: "no end date" is not a later date, and taking the
      // max over it would invent one.
      if (seen.expiresAt !== null) {
        seen.expiresAt = pack.expiresAt === null || pack.expiresAt > seen.expiresAt ? pack.expiresAt : seen.expiresAt;
      }
    }
    if (pack.subject && !packageSubject.has(pack.studentId)) packageSubject.set(pack.studentId, pack.subject);
    // Earliest assignment wins: the date the tutor was first given this
    // student, not the date of whichever package the query returned last.
    const was = assignedAt.get(pack.studentId);
    if (pack.assignedAt && (!was || pack.assignedAt < was)) assignedAt.set(pack.studentId, pack.assignedAt);

    /**
     * A student with a live package but no class yet is still THIS TUTOR'S
     * student, and must be on the roster.
     *
     * `TuitionPackage` *is* the assignment — adminplan puts a student, a
     * tutor, a subject, a rate and a period in this one model rather than a
     * second `Assignment` table. So the moment operations assign somebody, or
     * a family buys a package, the tutor has a student: before any
     * `TeachingSession` row exists, and therefore before the session roll-up
     * above can see them. Keying the roster on sessions alone meant a tutor
     * was assigned a student and their Students page still said "No students
     * yet" — with a paid package sitting against their name.
     *
     * Seeded empty on purpose. No classes, no attendance, no mark, no last
     * class: each renders as "—" rather than as a zero that would read as a
     * student who misses everything.
     */
    if (!byStudent.has(pack.studentId) && pack.student) {
      byStudent.set(pack.studentId, {
        student: pack.student,
        subjects: [],
        marks: [],
        attendance: [],
        lastSessionAt: null,
        nextSessionAt: null,
        classesTaught: 0,
      });
    }
  }

  const lastMessage = new Map<string, Date | null>();
  // Conversation is @@unique([studentId, tutorId]), so each student has at most one.
  const threadId = new Map<string, string>();
  for (const convo of conversations) {
    lastMessage.set(convo.studentId, convo.lastMessageAt);
    threadId.set(convo.studentId, convo.id);
  }

  // ---- the parents, and only the ones who consented ---------------------
  const studentIds = [...byStudent.keys()];
  const parents = await loadParents(studentIds, flag, now);

  // ---- hand it to the isolation rule ------------------------------------
  const source: RosterStudent[] = studentIds.map((id) => {
    const build = byStudent.get(id)!;
    const sessionsRemaining = remaining.get(id) ?? null;
    return {
      id,
      tutorId: viewer.tutorId,
      displayName: nameOf(build.student),
      subject: build.subjects[0] ?? packageSubject.get(id) ?? null,
      relationship: relationshipFor({ nextSessionAt: build.nextSessionAt, sessionsRemaining }, now),
      lastSessionAt: build.lastSessionAt,
      nextSessionAt: build.nextSessionAt,
      sessionsRemaining,
      /**
       * Null, deliberately. Nothing in this schema records an IB attainment
       * band for a student; `LessonNote.studentRating` is the tutor's own 1-5
       * read, and putting it on a 7-segment band strip would invent a grade
       * nobody awarded. It is carried in `mark` instead, with its scale
       * written out beside it.
       */
      band: null,
      parent: parents.get(id) ?? null,
    };
  });

  const entries = rosterFor(viewer.tutorId, source);

  // Extras are merged AFTER scoping, keyed by the ids that survived it — so an
  // annotation cannot resurrect a row the scope dropped.
  const rows: RosterRow[] = entries.map((entry) => {
    const build = byStudent.get(entry.id)!;
    return {
      ...entry,
      attendance: attendanceTrack(build.attendance),
      mark: averageMark(build.marks),
      lastMessageAt: lastMessage.get(entry.id) ?? null,
      conversationId: threadId.get(entry.id) ?? null,
      subjects: build.subjects,
      classesTaught: build.classesTaught,
      assignedAt: assignedAt.get(entry.id) ?? null,
      pack: rollUp.get(entry.id) ?? null,
    };
  });

  const subjects = [...new Set(rows.flatMap((row) => row.subjects))].sort((a, b) => a.localeCompare(b));
  return { viewer, rows, subjects, missing: flag.missing, source };
});

/** The roster, without the unscoped source rows the internal loader keeps. */
export async function loadRoster(): Promise<RosterLoad | null> {
  const load = await loadRosterInternal();
  if (!load) return null;
  const { viewer, rows, subjects, missing } = load;
  return { viewer, rows, subjects, missing };
}

/**
 * The parent on each student's record, with the consent decision already made.
 *
 * The consent must be the shown parent's own, never a co-parent's, and that
 * rule is the filter in the loop below: only rows that parent put on record
 * (`grantedByUserId`) or that sit on their own account, plus every refusal or
 * withdrawal in force about this child that no guardian put on record, which
 * can only close a contact. A row whose grantor is, or ever was, a parent or
 * guardian member of any household this child is or was in is that guardian's
 * own, and never applies to every guardian. Only a row with no grantor, an
 * `env:<username>` grantor, or a grantor who was never such a guardian (staff:
 * the admin console records a "no" on the child's account with the staff
 * member as grantor) applies to all of them.
 * `parentConsentFor` then keeps those about this student — on the child's
 * account, or carrying this family's id, so a row on the parent's own account
 * counts only with this family's id on it — and lets the newest decide. It
 * knows nothing about guardians itself. `roster-scope` enforces the result.
 * The contact is handed over as `{ consent: boolean }` rather than
 * pre-redacted, because the redaction and the sentence that replaces it belong
 * in one place and that place is `parentFor()` in roster-scope, which has the
 * tests.
 *
 * There is no `User.phone` column in this schema, so a parent's phone number
 * is simply not available to show. Null rather than a number borrowed from the
 * student's own profile: handing a tutor the child's phone under the parent's
 * name would be worse than showing nothing.
 */
async function loadParents(
  studentIds: string[],
  flag: { missing: boolean },
  now: number,
): Promise<Map<string, RosterStudent["parent"]>> {
  const out = new Map<string, RosterStudent["parent"]>();
  if (studentIds.length === 0) return out;

  // Every household each child is or was in. Only one they are still in shows
  // a parent; all of them say whose a "no" is (the loop below).
  const memberships = await soft(
    () =>
      prisma.familyMember.findMany({
        where: { userId: { in: studentIds } },
        select: { familyId: true, userId: true, leftAt: true },
      }),
    [],
    flag,
  );
  const current = memberships.filter((m) => m.leftAt === null);
  if (current.length === 0) return out;

  const familyIds = [...new Set(current.map((m) => m.familyId))];
  // Parents and guardians who have left (`leftAt` set) come too: never shown,
  // but a "no" one of them put on record stays theirs. `role` is free text and
  // an import writes "Parent", so it is read trimmed and lower-cased, as
  // family.ts reads it, rather than matched exactly in the query.
  const guardians = (
    await soft(
      () =>
        prisma.familyMember.findMany({
          where: { familyId: { in: memberships.map((m) => m.familyId) } },
          orderBy: { joinedAt: "asc" },
          select: {
            familyId: true,
            role: true,
            leftAt: true,
            user: { select: { id: true, firstName: true, lastName: true, email: true } },
          },
        }),
      [],
      flag,
    )
  ).filter((member) => PARENT_ROLES.includes(normaliseRole(member.role)));
  if (guardians.length === 0) return out;

  // Consent about these students only — on the child's account or their
  // family — never whatever the guardian agreed to elsewhere (`parentConsentFor`).
  const consents = await soft(
    () =>
      prisma.consentRecord.findMany({
        where: {
          kind: { in: [...PARENT_CONTACT_CONSENT_KINDS] },
          OR: [{ userId: { in: studentIds } }, { familyId: { in: familyIds } }],
        },
        select: {
          userId: true,
          familyId: true,
          kind: true,
          granted: true,
          revokedAt: true,
          grantedByUserId: true,
          createdAt: true,
        },
      }),
    [],
    flag,
  );

  for (const membership of current) {
    const scope = { studentId: membership.userId, familyId: membership.familyId };
    const inFamily = guardians.filter((guardian) => guardian.familyId === scope.familyId && guardian.leftAt === null);
    const households = memberships.filter((m) => m.userId === scope.studentId).map((m) => m.familyId);
    // A "no" about this child that no guardian put on record is every
    // guardian's. A row whose grantor is, or ever was, a parent or guardian
    // member of any household this child is or was in is that guardian's own —
    // a co-parent's, a departed parent's, a parent's in the child's other
    // household — and never applies to every guardian. Only a row with no
    // grantor, an `env:<username>` grantor, or a grantor who was never such a
    // guardian (staff: the admin console records a refusal on the child with
    // the staff member as grantor) applies to all. The "no" is a refusal on the
    // child's account or the household, or a grant there whose withdrawal is in
    // force, such as a guardian-email request staff withdrew. Never a live
    // grant, so it can close a contact and never open one. A sibling's own
    // rows are not about this child.
    const noForAll = consents.filter(
      (row) =>
        (row.userId === scope.studentId || (row.userId === null && row.familyId === scope.familyId)) &&
        (!row.granted || (row.revokedAt !== null && !(row.revokedAt.getTime() > now))) &&
        !guardians.some((other) => other.user.id === row.grantedByUserId && households.includes(other.familyId)),
    );
    // The parent shown is a parent who agreed. Per guardian: the rows they put
    // on record or that sit on their own account (a row there also needs this
    // family's id, which `parentConsentFor` checks), plus that "no", and the
    // newest decides. So a later refusal or withdrawal of their own, or one no
    // guardian put on record, hides the contact again; another guardian's does
    // not. A co-parent's grant, one left behind by a parent who has since left,
    // or a household row naming nobody opens no one's contact.
    const agreed = inFamily.find((guardian) =>
      parentConsentFor(
        [
          ...consents.filter((row) => row.grantedByUserId === guardian.user.id || row.userId === guardian.user.id),
          ...noForAll,
        ],
        scope,
      ),
    );
    const guardian = agreed ?? inFamily[0];
    // A student in two households keeps the one whose parent agreed.
    if (!guardian || out.get(membership.userId)?.consent) continue;
    out.set(membership.userId, {
      name: nameOf(guardian.user),
      email: guardian.user.email,
      phone: null,
      consent: agreed !== undefined,
    });
  }

  return out;
}

/* -------------------------------------------------------------------------- */
/* One student's record                                                       */
/* -------------------------------------------------------------------------- */

export type RecordSession = {
  id: string;
  scheduledAt: Date;
  subject: string;
  status: string;
  attendance: string | null;
  topics: string | null;
  homework: string | null;
  privateNote: string | null;
  sharedWithParent: boolean;
  noteId: string | null;
};

export type SubjectProgress = {
  subject: string;
  classes: number;
  attendance: Tally;
  mark: { value: number; count: number } | null;
  shared: number;
  shareable: number;
};

export type StudentRecord = {
  viewer: TutorViewer;
  entry: RosterRow;
  sessions: RecordSession[];
  progress: SubjectProgress[];
  reviews: Array<{ id: string; rating: number; quote: string; status: string; createdAt: Date }>;
  payments: Array<{ id: string; amountDisplay: string; paidAt: Date | null; note: string | null }>;
  missing: boolean;
};

/**
 * One student, or null.
 *
 * The id comes from the URL and is NEVER used as a query filter on its own. It
 * is looked up inside the already-scoped roster by `studentFor()`, so a foreign
 * id and a deleted id give the same answer — and the caller renders the same
 * not-found for both, which is the only answer that does not confirm the
 * student exists.
 */
/**
 * Just the scoping half of `loadStudent`: the viewer and the roster entry, or
 * null for a student who is not this tutor's (indistinguishable from absent).
 * For surfaces that need ownership and writability but not the whole record.
 */
export async function scopedStudent(studentId: string): Promise<{ viewer: TutorViewer; entry: RosterRow } | null> {
  const roster = await loadRosterInternal();
  if (!roster) return null;
  const scoped = studentFor(roster.viewer.tutorId, roster.source, studentId);
  const entry = scoped ? roster.rows.find((row) => row.id === scoped.id) : undefined;
  return entry ? { viewer: roster.viewer, entry } : null;
}

export async function loadStudent(studentId: string): Promise<StudentRecord | null> {
  const roster = await loadRosterInternal();
  if (!roster) return null;

  const scoped = studentFor(roster.viewer.tutorId, roster.source, studentId);
  if (!scoped) return null;
  const entry = roster.rows.find((row) => row.id === scoped.id);
  if (!entry) return null;

  // Decision 6: a parent's contact shown to a tutor is logged. Best-effort —
  // a failed log row must not take the student's record down with it.
  if (entry.parentContact) {
    await prisma.auditLog
      .create({
        data: {
          actorId: roster.viewer.userId,
          action: "tutor.parent_contact_viewed",
          entityType: "User",
          entityId: scoped.id,
          afterJson: { tutorId: roster.viewer.tutorId },
        },
      })
      .catch(() => undefined);
  }

  const flag = { missing: roster.missing };

  const [sessions, reviews, payments] = await Promise.all([
    soft(
      () =>
        prisma.teachingSession.findMany({
          // Both halves required: the tutor's own id AND the student that
          // survived `studentFor`. Either alone would be a hole.
          where: { tutorId: roster.viewer.tutorId, studentId: scoped.id },
          orderBy: { scheduledAt: "desc" },
          take: 100,
          select: {
            id: true,
            scheduledAt: true,
            subject: true,
            status: true,
            attendance: { where: { userId: scoped.id }, select: { status: true } },
            lessonNotes: {
              where: { tutorId: roster.viewer.tutorId },
              select: {
                id: true,
                topicsCovered: true,
                homework: true,
                privateNote: true,
                sharedWithParent: true,
                studentRating: true,
              },
            },
          },
        }),
      [],
      flag,
    ),
    soft(
      () =>
        prisma.tutorReview.findMany({
          where: { tutorId: roster.viewer.tutorId, authorUserId: scoped.id },
          orderBy: { createdAt: "desc" },
          take: 20,
          select: { id: true, rating: true, quote: true, status: true, createdAt: true },
        }),
      [],
      flag,
    ),
    soft(
      () =>
        prisma.payment.findMany({
          where: { tutorId: roster.viewer.tutorId, studentId: scoped.id, status: "paid" },
          orderBy: { paidAt: "desc" },
          take: 20,
          select: { id: true, amount: true, currency: true, paidAt: true, note: true },
        }),
      [],
      flag,
    ),
  ]);

  const recordSessions: RecordSession[] = sessions.map((row) => {
    const note = row.lessonNotes[0] ?? null;
    return {
      id: row.id,
      scheduledAt: row.scheduledAt,
      subject: row.subject,
      status: row.status,
      attendance: row.attendance[0]?.status ?? null,
      topics: note?.topicsCovered ?? null,
      homework: note?.homework ?? null,
      privateNote: note?.privateNote ?? null,
      sharedWithParent: note?.sharedWithParent ?? false,
      noteId: note?.id ?? null,
    };
  });

  // ---- progress, per subject -------------------------------------------
  type Rollup = {
    subject: string;
    classes: number;
    marks: Array<number | null>;
    register: Array<{ status: string }>;
    shared: number;
    shareable: number;
  };
  const rollups = new Map<string, Rollup>();
  for (const row of sessions) {
    const key = row.subject || "Tuition";
    const rollup: Rollup =
      rollups.get(key) ?? { subject: key, classes: 0, marks: [], register: [], shared: 0, shareable: 0 };
    if (row.status === "completed") rollup.classes += 1;
    for (const mark of row.attendance) rollup.register.push({ status: mark.status });
    const note = row.lessonNotes[0];
    if (note) {
      rollup.marks.push(note.studentRating);
      rollup.shareable += 1;
      if (note.sharedWithParent) rollup.shared += 1;
    }
    rollups.set(key, rollup);
  }

  return {
    viewer: roster.viewer,
    entry,
    sessions: recordSessions,
    progress: [...rollups.values()]
      .map((row) => ({
        subject: row.subject,
        classes: row.classes,
        attendance: attendanceTrack(row.register),
        mark: averageMark(row.marks),
        shared: row.shared,
        shareable: row.shareable,
      }))
      .sort((a, b) => b.classes - a.classes || a.subject.localeCompare(b.subject)),
    reviews,
    payments: payments.map((row) => ({
      id: row.id,
      // Rendered from the Decimal the database returned. Never Number()-ed:
      // `Number(decimal)` reintroduces exactly the float error the money code
      // exists to keep out of this codebase.
      amountDisplay: formatMoney(toMoney(row.amount), row.currency),
      paidAt: row.paidAt,
      note: row.note,
    })),
    missing: flag.missing,
  };
}

/* -------------------------------------------------------------------------- */
/* Standing                                                                   */
/* -------------------------------------------------------------------------- */

export type StandingRank = { scope: string; position: number; peers: number } | null;

export type StandingLoad = {
  viewer: TutorViewer;
  standing: Standing;
  inputs: QualityInputs;
  /** The profile checks the completeness measure says are still missing. */
  completenessGaps: string[];
  band: number | null;
  rank: StandingRank;
  missing: boolean;
};

/**
 * The live standing panel.
 *
 * `loadQualityInputs` is the admin console's own loader — the same seven
 * components the ranking board is built from, read from the same tables. The
 * alternative was a second reader of the same rows, which is how a tutor and
 * an operator end up looking at two different numbers for the same tutor with
 * nobody able to say which is right.
 */
export async function loadStanding(): Promise<StandingLoad | null> {
  const viewer = await currentTutor();
  if (!viewer) return null;

  const flag = { missing: false };
  const breakdown = await soft(() => loadQualityInputs(viewer.tutorId), null, flag);
  const inputs: QualityInputs = breakdown?.inputs ?? {};

  return {
    viewer,
    standing: tutorStanding({ quality: inputs }),
    inputs,
    completenessGaps: breakdown?.completenessGaps ?? [],
    band: breakdown ? computeQualityScore(inputs).band : null,
    rank: await loadRank(viewer.tutorId, flag),
    missing: flag.missing,
  };
}

/**
 * Where this tutor sits among the tutors teaching the same subject in the same
 * city.
 *
 * Two counts rather than a sorted page of peers: the position is "how many
 * score above me, plus one", which needs no ordering and no limit. Null when
 * the tutor has no subject or no city on their profile — a rank against
 * "everybody" is not a rank anybody can act on.
 */
async function loadRank(tutorId: string, flag: { missing: boolean }): Promise<StandingRank> {
  const me = await soft(
    () =>
      prisma.tutor.findUnique({
        where: { id: tutorId },
        select: {
          quality: { select: { score: true } },
          subjects: { take: 1, orderBy: { priority: "desc" }, select: { subjectSlug: true, subjectName: true } },
          locations: { take: 1, orderBy: { priority: "desc" }, select: { citySlug: true, cityName: true } },
        },
      }),
    null,
    flag,
  );

  const score = me?.quality?.score;
  const subject = me?.subjects[0];
  const city = me?.locations[0];
  if (typeof score !== "number" || !subject || !city) return null;

  const peerWhere: Prisma.TutorWhereInput = {
    deletedAt: null,
    status: "active",
    subjects: { some: { subjectSlug: subject.subjectSlug } },
    locations: { some: { citySlug: city.citySlug } },
    quality: { isNot: null },
  };

  const [peers, above] = await Promise.all([
    soft(() => prisma.tutor.count({ where: peerWhere }), 0, flag),
    soft(() => prisma.tutor.count({ where: { ...peerWhere, quality: { score: { gt: score } } } }), 0, flag),
  ]);
  if (peers === 0) return null;

  return { scope: `${subject.subjectName} in ${city.cityName}`, position: above + 1, peers };
}

/* -------------------------------------------------------------------------- */
/* Notifications                                                              */
/* -------------------------------------------------------------------------- */

/** The events a tutor can actually be notified about. */
export const TUTOR_EVENTS = EVENTS.filter((event) => event.audiences.includes("tutor"));

export type PreferenceRow = { eventType: string; channels: Channel[] };

export type NotificationLoad = {
  rows: NotificationRow[];
  unread: number;
  preferences: PreferenceRow[];
  missing: boolean;
};

export async function loadNotifications(): Promise<NotificationLoad | null> {
  const viewer = await currentTutor();
  if (!viewer) return null;

  const flag = { missing: false };
  const [rows, prefs] = await Promise.all([
    soft(
      () =>
        prisma.notification.findMany({
          where: { userId: viewer.userId },
          orderBy: [{ readAt: "asc" }, { createdAt: "desc" }],
          take: 100,
          select: {
            id: true,
            kind: true,
            title: true,
            body: true,
            href: true,
            priority: true,
            readAt: true,
            createdAt: true,
          },
        }),
      [],
      flag,
    ),
    soft(
      () =>
        prisma.notificationPreference.findMany({
          where: { userId: viewer.userId },
          select: { eventType: true, channels: true },
        }),
      [],
      flag,
    ),
  ]);

  // `actorName` is phase 14. Read on its own, with its own flag, so a missing
  // column names nobody rather than emptying the whole bell.
  if (rows.length > 0 && (await phase14Ready())) {
    const actors = await soft(
      () =>
        prisma.notification.findMany({
          where: { userId: viewer.userId, id: { in: rows.map((row) => row.id) }, actorName: { not: null } },
          select: { id: true, actorName: true },
        }),
      [],
      { missing: false },
    );
    const byId = new Map(actors.map((row) => [row.id, row.actorName]));
    for (const row of rows as NotificationRow[]) row.actorName = byId.get(row.id) ?? null;
  }

  return {
    rows,
    unread: rows.filter((row) => !row.readAt).length,
    preferences: prefs.map((pref) => ({
      eventType: pref.eventType,
      channels: pref.channels.filter((c): c is Channel => (CHANNELS as readonly string[]).includes(c)),
    })),
    missing: flag.missing,
  };
}

/* -------------------------------------------------------------------------- */
/* The weekly digest                                                          */
/* -------------------------------------------------------------------------- */

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export async function loadDigest(now: Date = new Date()): Promise<DigestLine[]> {
  const viewer = await currentTutor();
  if (!viewer) return [];

  const flag = { missing: false };
  const since = new Date(now.getTime() - WEEK_MS);

  const [sessions, payouts, requests] = await Promise.all([
    soft(
      () =>
        prisma.teachingSession.findMany({
          where: { tutorId: viewer.tutorId, scheduledAt: { gte: since, lte: now } },
          select: {
            id: true,
            status: true,
            lessonNotes: { select: { id: true } },
            attendance: { select: { id: true } },
          },
        }),
      [],
      flag,
    ),
    soft(
      () =>
        prisma.payout.findMany({
          where: { tutorId: viewer.tutorId, status: { in: ["approved", "paid"] }, periodEnd: { gte: since } },
          select: { netAmount: true, currency: true },
        }),
      [],
      flag,
    ),
    soft(() => prisma.demoRequest.count({ where: { tutorId: viewer.tutorId, createdAt: { gte: since } } }), 0, flag),
  ]);

  const taught = sessions.filter((s) => s.status === "completed");
  const earned = payouts.reduce((sum, row) => add(sum, toMoney(row.netAmount)), zero());

  return weeklyDigest({
    classesTaught: taught.length,
    classesCancelled: sessions.filter((s) => s.status === "cancelled" || s.status === "no_show").length,
    earnedDisplay: payouts.length > 0 ? formatMoney(earned, payouts[0]?.currency ?? viewer.currency) : null,
    newRequests: requests,
    needsYou: [
      {
        label: "classes still need a register",
        href: "/tutor/schedule",
        count: taught.filter((s) => s.attendance.length === 0).length,
      },
      {
        label: "classes still need a lesson note",
        href: "/tutor/schedule",
        count: taught.filter((s) => s.lessonNotes.length === 0).length,
      },
    ],
  });
}

/* -------------------------------------------------------------------------- */
/* Reviews                                                                    */
/* -------------------------------------------------------------------------- */

export type TutorReviewRow = {
  id: string;
  authorName: string;
  authorRole: string | null;
  location: string | null;
  rating: number;
  quote: string;
  status: string;
  rejectionReason: string | null;
  replyBody: string | null;
  replyAt: Date | null;
  createdAt: Date;
  sessionId: string | null;
};

export type ReviewsLoad = {
  viewer: TutorViewer;
  rows: TutorReviewRow[];
  /** Completed classes with no review and no outstanding ask. */
  askable: Array<{ id: string; subject: string; scheduledAt: Date; studentName: string }>;
  missing: boolean;
};

export async function loadReviews(): Promise<ReviewsLoad | null> {
  const viewer = await currentTutor();
  if (!viewer) return null;

  const flag = { missing: false };
  const [rows, completed, asked] = await Promise.all([
    soft(
      () =>
        prisma.tutorReview.findMany({
          where: { tutorId: viewer.tutorId },
          orderBy: { createdAt: "desc" },
          take: 100,
          select: {
            id: true,
            authorName: true,
            authorRole: true,
            location: true,
            rating: true,
            quote: true,
            status: true,
            rejectionReason: true,
            replyBody: true,
            replyAt: true,
            createdAt: true,
            sessionId: true,
          },
        }),
      [],
      flag,
    ),
    soft(
      () =>
        prisma.teachingSession.findMany({
          where: { tutorId: viewer.tutorId, status: "completed", studentId: { not: null } },
          orderBy: { scheduledAt: "desc" },
          take: 40,
          select: {
            id: true,
            subject: true,
            scheduledAt: true,
            student: { select: { firstName: true, lastName: true, email: true } },
            reviews: { select: { id: true } },
          },
        }),
      [],
      flag,
    ),
    soft(
      () =>
        prisma.reviewRequest.findMany({
          where: { tutorId: viewer.tutorId, status: { in: ["pending", "sent", "opened"] } },
          select: { sessionId: true },
        }),
      [],
      flag,
    ),
  ]);

  const outstanding = new Set(asked.map((row) => row.sessionId).filter((id): id is string => Boolean(id)));

  return {
    viewer,
    rows,
    askable: completed
      .filter((row) => row.reviews.length === 0 && !outstanding.has(row.id) && row.student !== null)
      .slice(0, 12)
      .map((row) => ({
        id: row.id,
        subject: row.subject,
        scheduledAt: row.scheduledAt,
        studentName: nameOf(row.student!),
      })),
    missing: flag.missing,
  };
}

/* -------------------------------------------------------------------------- */
/* Policy and security                                                        */
/* -------------------------------------------------------------------------- */

export type DeviceRow = {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
};

export async function loadDevices(): Promise<{ rows: DeviceRow[]; missing: boolean } | null> {
  const viewer = await currentTutor();
  if (!viewer) return null;

  const flag = { missing: false };
  const rows = await soft(
    () =>
      prisma.session.findMany({
        where: { userId: viewer.userId, expiresAt: { gte: new Date() } },
        orderBy: { createdAt: "desc" },
        take: 25,
        select: { id: true, ipAddress: true, userAgent: true, createdAt: true, expiresAt: true, revokedAt: true },
      }),
    [],
    flag,
  );

  return { rows, missing: flag.missing };
}
