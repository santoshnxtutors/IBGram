"use server";

import { revalidatePath } from "next/cache";
import type { Prisma } from "@prisma/client";

import { getStudentUser } from "@/lib/student/viewer";
import { prisma } from "@/lib/db";
import { isMissingSchema } from "@/lib/student/payments";
import { homeworkFolder, parseFiles, readFiles, type MyHomework } from "@/lib/tutor/homework";
import { cloudinaryAccount } from "@/lib/integrations/runtime";

/**
 * The student's half of tracked homework (studentplan.md §S2): read it, hand
 * it in.
 *
 * The same rule as `../actions.ts`: the student comes from the session cookie
 * and goes into every `where`, so another family's homework is not found
 * rather than found-and-refused. And the same gate as the class list: homework
 * on a note the tutor has not shared does not exist yet, because its words
 * are still withheld.
 *
 * Read through an action after the board mounts, not by the page's loader,
 * for two reasons: a hand-in has to re-read it without reloading the page,
 * and a fault here must cost the student their due dates, not their whole
 * timetable. ponytail: one round trip after first paint; fold it into
 * `loadStudentClasses` if that ever shows.
 */

const SHARED = { sharedWithParent: true } as const;

export async function loadMyHomeworkAction(): Promise<{ ok: true; rows: MyHomework[] } | { ok: false; error: string }> {
  const viewer = (await getStudentUser())?.id;
  if (!viewer) return { ok: false, error: "Sign in again to see your homework." };

  try {
    const rows = await prisma.homework.findMany({
      where: { studentId: viewer, lessonNote: SHARED },
      // Oldest first, so a class with two tracked rows shows the one the tutor's note edits.
      orderBy: { createdAt: "asc" },
      take: 200,
      select: {
        id: true,
        sessionId: true,
        dueAt: true,
        attachments: true,
        submissions: {
          where: { studentId: viewer },
          take: 1,
          select: { body: true, attachments: true, submittedAt: true, mark: true, feedback: true, reviewedAt: true },
        },
      },
    });

    return {
      ok: true,
      rows: rows.map((row) => {
        const handedIn = row.submissions[0] ?? null;
        return {
          id: row.id,
          sessionId: row.sessionId,
          dueAt: row.dueAt,
          files: readFiles(row.attachments),
          submission: handedIn
            ? {
                body: handedIn.body,
                files: readFiles(handedIn.attachments),
                submittedAt: handedIn.submittedAt,
                mark: handedIn.mark,
                feedback: handedIn.feedback,
                reviewedAt: handedIn.reviewedAt,
              }
            : null,
        };
      }),
    };
  } catch (error) {
    if (isMissingSchema(error)) {
      return { ok: false, error: "Due dates and handing work in are not switched on for this account yet." };
    }
    throw error;
  }
}

/**
 * Hand work in, or hand in a better version.
 *
 * One row per student per homework: a second hand-in UPDATES it and clears
 * the review stamp, so the corrected version goes back into the tutor's queue
 * instead of sitting under a mark that was given to the first one. The old
 * mark and feedback stay readable until the tutor writes new ones.
 */
export async function handInHomeworkAction(form: FormData): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const user = await getStudentUser();
  if (!user?.id) return { ok: false, error: "Sign in again to hand your work in." };

  const field = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value.trim() : "";
  };
  const homeworkId = field("homeworkId");
  const body = field("body");
  if (!homeworkId) return { ok: false, error: "That homework could not be identified. Reload the page." };
  if (body.length > 4000) return { ok: false, error: "Keep your answer under 4000 characters, or attach it as a file." };

  try {
    const homework = await prisma.homework.findFirst({
      where: { id: homeworkId, studentId: user.id, lessonNote: SHARED },
      select: {
        id: true,
        session: { select: { subject: true } },
        tutor: { select: { userId: true } },
        submissions: { where: { studentId: user.id }, select: { id: true } },
      },
    });
    if (!homework) return { ok: false, error: "That homework is not on your account." };

    const attached = parseFiles(
      field("files"),
      homeworkFolder.handedIn(homework.id, user.id),
      (await cloudinaryAccount()).cloudName,
    );
    if ("error" in attached) return { ok: false, error: attached.error };
    // HomeworkSubmission_content_check refuses this too; a sentence beats its error.
    if (!body && attached.files.length === 0) {
      return { ok: false, error: "Write your answer or attach your work — there is nothing to hand in yet." };
    }

    const again = homework.submissions.length > 0;
    const now = new Date();
    const content = { body: body || null, attachments: attached.files as Prisma.InputJsonValue, submittedAt: now };
    const saved = await prisma.homeworkSubmission.upsert({
      where: { homeworkId_studentId: { homeworkId: homework.id, studentId: user.id } },
      create: { homeworkId: homework.id, studentId: user.id, ...content },
      update: { ...content, reviewedAt: null, reviewedById: null },
      select: { id: true },
    });

    /**
     * Told, not awaited into the result: the work is handed in whether or not
     * the bell rings, and an error here would tell the student it was not.
     */
    if (homework.tutor.userId) {
      const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.username;
      await prisma.notification
        .create({
          data: {
            userId: homework.tutor.userId,
            kind: "homework.submitted",
            title: `${homework.session.subject} homework ${again ? "handed in again" : "handed in"}`,
            body: `${name} handed in their homework. It is waiting for your mark.`,
            href: "/tutor/homework",
            priority: "normal",
            subjectType: "HomeworkSubmission",
            subjectId: saved.id,
          },
        })
        .catch(() => undefined);
    }

    revalidatePath("/student/schedule");
    revalidatePath("/tutor/homework");
    return {
      ok: true,
      message: again ? "Handed in again. Your tutor will mark the new version." : "Handed in. Your tutor has been told.",
    };
  } catch (error) {
    if (isMissingSchema(error)) return { ok: false, error: "Handing work in is not switched on for this account yet." };
    throw error;
  }
}
