import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import {
  type LessonTemplate,
  forSubject,
  orderTemplates,
} from "@/lib/tutor/templates";
import {
  type ResourceKind,
  type TutorResource,
  groupBySubject,
  isResourceKind,
  safeResourceUrl,
} from "@/lib/tutor/resources";

import { MIGRATION_PENDING, type TutorScope, isNotMigrated, loadTimetable } from "./t3-data";
import { loadRoster } from "./t5-data";

/**
 * Reads for the tutor's own library — teacherplan.md §7 Phase T3.
 *
 * *"Lesson plan templates — save a plan, reuse it across students."*
 * *"Resources — a library the tutor owns, attachable to any session or
 * student."*
 *
 * The same two rules as `t3-data.ts` hold here:
 *
 * **The tutor id comes from the session, never from the URL.** Every `where`
 * below carries `scope.tutorId`, so another tutor's plan is not found rather
 * than found-and-rejected.
 *
 * **A missing table is a sentence, not a 500.** On an environment without
 * `database/migrations/teacher/004-lesson-templates-and-resources.sql`, every
 * read here returns `MIGRATION_PENDING` rather than throwing. A gate that
 * reads an unmigrated table and throws 500s every page that renders it.
 */

export type LibraryView =
  | typeof MIGRATION_PENDING
  | {
      templates: LessonTemplate[];
      resources: TutorResource[];
      grouped: Array<{ subject: string; items: TutorResource[] }>;
    };

/**
 * The order the database returns plans in: most recently taught from, first.
 *
 * `orderTemplates` sorts the rows again in memory, so this is not about what
 * the tutor sees — it is about `take: 200`. Unordered, the database is free to
 * hand back any 200 of a prolific tutor's plans, so the four they teach weekly
 * can be the ones that fall off the end. Ordering here means the truncation
 * drops the plans written once and never used, which is the only 200 worth
 * keeping. It matches `orderTemplates` key for key, so the page cannot show a
 * different "top" than the slice it was given.
 *
 * `nulls: "last"` is explicit because Postgres puts nulls FIRST on a DESC sort
 * — so a plain descending order on a nullable column would do precisely the
 * wrong thing, filling the slice with never-used plans. The index on
 * (tutorId, isActive, lastUsedAt) still serves the two equality columns.
 *
 * The name breaks the final tie so the slice is the same between two calls. A
 * truncation that reshuffles is how a plan appears and disappears on refresh.
 */
const TEMPLATE_ORDER: Prisma.LessonTemplateOrderByWithRelationInput[] = [
  { lastUsedAt: { sort: "desc", nulls: "last" } },
  { usageCount: "desc" },
  { name: "asc" },
];

/** Prisma rows carry Decimals and nullable columns; narrow to the pure types. */
function toTemplate(row: {
  id: string;
  name: string;
  subject: string | null;
  topics: string;
  homework: string | null;
  notes: string | null;
  durationMinutes: number | null;
  usageCount: number;
  lastUsedAt: Date | null;
}): LessonTemplate {
  return { ...row };
}

function toResource(row: {
  id: string;
  title: string;
  description: string | null;
  kind: string;
  assetId: string | null;
  url: string | null;
  subject: string | null;
  createdAt: Date;
}): TutorResource {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    // The column is a free string; narrow it at the boundary rather than
    // casting, so a row written by a future migration cannot widen the type
    // everything downstream relies on.
    kind: (isResourceKind(row.kind) ? row.kind : "file") as ResourceKind,
    assetId: row.assetId,
    // Re-checked on the way OUT, not only on the way in. A row written before
    // the allow-list existed, or by a direct SQL edit, must not become a
    // javascript: link in a student's browser because it was trusted once.
    url: safeResourceUrl(row.url),
    subject: row.subject,
    createdAt: row.createdAt,
  };
}

/** Everything the library page needs, in one pass. */
export async function loadLibrary(scope: TutorScope): Promise<LibraryView> {
  try {
    const [templates, resources] = await Promise.all([
      prisma.lessonTemplate.findMany({
        where: { tutorId: scope.tutorId, isActive: true },
        select: {
          id: true,
          name: true,
          subject: true,
          topics: true,
          homework: true,
          notes: true,
          durationMinutes: true,
          usageCount: true,
          lastUsedAt: true,
        },
        orderBy: TEMPLATE_ORDER,
        // A ceiling, because this renders in one page. A tutor with more than
        // 200 saved plans has a search problem, not a list problem.
        take: 200,
      }),
      prisma.tutorResource.findMany({
        where: { tutorId: scope.tutorId, isActive: true },
        select: {
          id: true,
          title: true,
          description: true,
          kind: true,
          assetId: true,
          url: true,
          subject: true,
          createdAt: true,
        },
        take: 500,
      }),
    ]);

    const mapped = resources.map(toResource);

    return {
      templates: orderTemplates(templates.map(toTemplate)),
      resources: mapped,
      grouped: groupBySubject(mapped),
    };
  } catch (caught) {
    if (isNotMigrated(caught)) return MIGRATION_PENDING;
    throw caught;
  }
}

/**
 * The plans worth offering for one class.
 *
 * Subject-matching plans first, everything else still reachable — a tutor
 * teaching Physics may legitimately want a plan filed under Maths, and a
 * picker that hides it looks broken.
 */
export async function loadTemplatesForClass(
  scope: TutorScope,
  subject: string | null,
): Promise<LessonTemplate[] | typeof MIGRATION_PENDING> {
  try {
    const rows = await prisma.lessonTemplate.findMany({
      where: { tutorId: scope.tutorId, isActive: true },
      select: {
        id: true,
        name: true,
        subject: true,
        topics: true,
        homework: true,
        notes: true,
        durationMinutes: true,
        usageCount: true,
        lastUsedAt: true,
      },
      // Same reason as `loadLibrary`: the slice has to be the 200 that matter.
      orderBy: TEMPLATE_ORDER,
      take: 200,
    });
    return forSubject(rows.map(toTemplate), subject);
  } catch (caught) {
    if (isNotMigrated(caught)) return MIGRATION_PENDING;
    throw caught;
  }
}

/**
 * What is attached to one class, for the lesson note and the parent recap.
 *
 * Scoped through the resource's owner rather than by the session alone: the
 * session id arrives from a page parameter, and a link row whose resource
 * belongs to a different tutor must not be readable by passing a session id.
 */
export async function loadSessionResources(
  scope: TutorScope,
  sessionId: string,
): Promise<TutorResource[] | typeof MIGRATION_PENDING> {
  try {
    const links = await prisma.resourceLink.findMany({
      where: { sessionId, resource: { tutorId: scope.tutorId, isActive: true } },
      select: {
        resource: {
          select: {
            id: true,
            title: true,
            description: true,
            kind: true,
            assetId: true,
            url: true,
            subject: true,
            createdAt: true,
          },
        },
      },
      take: 100,
    });
    return links.map((link) => toResource(link.resource));
  } catch (caught) {
    if (isNotMigrated(caught)) return MIGRATION_PENDING;
    throw caught;
  }
}

/** A resource as one student has it: handed to them, or riding on one of their classes. */
export type StudentAttachment = {
  resource: TutorResource;
  /** The class it was attached to. Null when it was given to the student directly. */
  session: { id: string; subject: string; scheduledAt: Date } | null;
};

/**
 * What a student has been given, across every class.
 *
 * Both kinds of link, because the student's own Resources slot reads both —
 * `classes-loader.ts` asks for links on the student AND links on any class of
 * theirs. Reading only the first would leave the tutor's page saying nothing
 * is attached while the student is looking at a worksheet, with nowhere on the
 * tutor's side to take it back from.
 *
 * `scope` is only ever asked for the tutor id, and is typed to say so: the
 * student record has already resolved the signed-in tutor once, and passes
 * that rather than paying for a second `tutorScope()`.
 */
export async function loadStudentResources(
  scope: Pick<TutorScope, "tutorId">,
  studentId: string,
): Promise<StudentAttachment[] | typeof MIGRATION_PENDING> {
  try {
    const links = await prisma.resourceLink.findMany({
      where: {
        OR: [{ studentId }, { session: { studentId } }],
        resource: { tutorId: scope.tutorId, isActive: true },
      },
      // Newest first, so the 200 kept are the most recently given.
      orderBy: { createdAt: "desc" },
      select: {
        session: { select: { id: true, subject: true, scheduledAt: true } },
        resource: {
          select: {
            id: true,
            title: true,
            description: true,
            kind: true,
            assetId: true,
            url: true,
            subject: true,
            createdAt: true,
          },
        },
      },
      take: 200,
    });
    return links.map((link) => ({ resource: toResource(link.resource), session: link.session }));
  } catch (caught) {
    if (isNotMigrated(caught)) return MIGRATION_PENDING;
    throw caught;
  }
}

/** Something a resource can be attached to, already worded for the picker. */
export type AttachTarget = { id: string; label: string };

export type AttachTargets = {
  /** Classes still to come, soonest first. */
  classes: AttachTarget[];
  /** The students the tutor is teaching now. */
  students: AttachTarget[];
};

// ponytail: a fixed fortnight of classes; add a date search if tutors need to attach further ahead.
const ATTACH_AHEAD_MS = 14 * 86_400_000;

/**
 * What a resource on a library row can be attached to.
 *
 * Both lists come from the loaders that already own their scoping —
 * `loadTimetable` for the tutor's calendar, `loadRoster` (the one caller of
 * `rosterFor`) for the students. Querying either again here would be a second
 * place to forget the tutor id.
 *
 * Left out: a cancelled or moved class, which nobody will sit, and a class
 * with no student on it, since the student's slot finds class material through
 * the class's student — attaching to either reaches nobody. And a past student,
 * whose record is read-only (rule 2 of `roster-scope.ts`).
 */
export async function loadAttachTargets(
  scope: TutorScope,
  now: Date,
): Promise<AttachTargets | typeof MIGRATION_PENDING> {
  const [timetable, roster] = await Promise.all([
    loadTimetable(scope, now, new Date(now.getTime() + ATTACH_AHEAD_MS)),
    loadRoster(),
  ]);
  if (timetable === MIGRATION_PENDING) return MIGRATION_PENDING;

  return {
    classes: timetable.classes
      .filter((klass) => klass.studentId && klass.status !== "cancelled" && klass.status !== "rescheduled")
      .map((klass) => ({ id: klass.id, label: `${klass.subject} · ${klass.studentName} — ${klass.date} ${klass.clock}` })),
    students: (roster?.rows ?? [])
      .filter((row) => !row.readOnly)
      .map((row) => ({ id: row.id, label: row.subject ? `${row.displayName} · ${row.subject}` : row.displayName })),
  };
}
