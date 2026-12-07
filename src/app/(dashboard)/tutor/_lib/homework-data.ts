import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { inZone } from "@/lib/sessions/timezone";
import { readFiles, type HomeworkFile } from "@/lib/tutor/homework";

import { MIGRATION_PENDING, isNotMigrated, type TutorScope } from "./t3-data";

/**
 * What students handed in to this tutor — teacherplan T3 "Homework review:
 * see submissions, mark them, give feedback".
 *
 * The rules of `t3-data.ts` hold: the tutor comes from the session and is in
 * every `where` (through the homework's own `tutorId`), and a missing table is
 * `MIGRATION_PENDING`, a sentence on the page rather than a 500.
 */

export type HandedIn = {
  id: string;
  studentName: string;
  subject: string;
  /** The class it was set in, in the tutor's zone. */
  setOn: string;
  /**
   * The words the family was given: the note's, which an operations
   * correction edits, falling back to the tracked row's copy.
   */
  homework: string;
  due: string | null;
  /** Handed in after the due date — worth a word, never a refusal. */
  late: boolean;
  body: string | null;
  files: HomeworkFile[];
  submittedAt: string;
  /** The exact instant, sent back with a review so a newer version is never marked unseen. */
  version: string;
  mark: string | null;
  feedback: string | null;
};

const SELECT = {
  id: true,
  body: true,
  attachments: true,
  submittedAt: true,
  mark: true,
  feedback: true,
  student: { select: { firstName: true, lastName: true, username: true } },
  homework: {
    select: {
      body: true,
      dueAt: true,
      session: { select: { subject: true, scheduledAt: true } },
      lessonNote: { select: { homework: true } },
    },
  },
} satisfies Prisma.HomeworkSubmissionSelect;

type Row = Prisma.HomeworkSubmissionGetPayload<{ select: typeof SELECT }>;

function shape(row: Row, zone: string): HandedIn {
  const { homework } = row;
  return {
    id: row.id,
    studentName:
      [row.student.firstName, row.student.lastName].filter(Boolean).join(" ").trim() || row.student.username,
    subject: homework.session.subject,
    setOn: inZone(homework.session.scheduledAt, zone).label,
    homework: homework.lessonNote?.homework?.trim() || homework.body,
    due: homework.dueAt ? inZone(homework.dueAt, zone).label : null,
    late: homework.dueAt !== null && row.submittedAt.getTime() > homework.dueAt.getTime(),
    body: row.body,
    files: readFiles(row.attachments),
    submittedAt: inZone(row.submittedAt, zone).label,
    version: row.submittedAt.toISOString(),
    mark: row.mark,
    feedback: row.feedback,
  };
}

export async function loadHandedIn(
  scope: TutorScope,
): Promise<{ waiting: HandedIn[]; marked: HandedIn[] } | typeof MIGRATION_PENDING> {
  try {
    const [waiting, marked] = await Promise.all([
      // Oldest first: the work a student has waited longest on is the one to mark.
      prisma.homeworkSubmission.findMany({
        where: { reviewedAt: null, homework: { tutorId: scope.tutorId } },
        orderBy: { submittedAt: "asc" },
        take: 50,
        select: SELECT,
      }),
      prisma.homeworkSubmission.findMany({
        where: { reviewedAt: { not: null }, homework: { tutorId: scope.tutorId } },
        orderBy: { reviewedAt: "desc" },
        take: 20,
        select: SELECT,
      }),
    ]);
    return {
      waiting: waiting.map((row) => shape(row, scope.timezone)),
      marked: marked.map((row) => shape(row, scope.timezone)),
    };
  } catch (caught) {
    if (isNotMigrated(caught)) return MIGRATION_PENDING;
    throw caught;
  }
}
