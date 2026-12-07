import type { NextRequest } from "next/server";

import { getServerUser } from "@/lib/auth/server";
import { prisma } from "@/lib/db";
import { isMissingSchema } from "@/lib/student/payments";
import { fileProblem, homeworkFolder } from "@/lib/tutor/homework";
import { storeUpload } from "@/lib/uploads";

import { tutorScope } from "../../_lib/t3-data";
import { ownedSessionWhere } from "../../_lib/t3-rules";

/**
 * One homework file, stored and described, for a form that saves it later.
 *
 * A route rather than an action for the reason the class chat gives: an
 * action's body is capped at 1 MB, and a phone photo of a worked answer is
 * three. Both halves use it — the tutor attaching a worksheet to a class
 * (`sessionId`) and the student handing work in (`homeworkId`) — because the
 * only difference is who the folder belongs to.
 *
 * The id in the form is a claim. The row is found WITH the caller in the
 * `where`, and the folder is built from the id the database returned, so a
 * file can only ever land in a folder its uploader owns. `parseFiles` then
 * refuses, at save time, a file from anywhere else (`storedIn` says what that
 * means on disk and on Cloudinary).
 */

export const dynamic = "force-dynamic";

const refuse = (error: string, status: number) => Response.json({ error }, { status });

export async function POST(request: NextRequest) {
  const user = await getServerUser();
  if (!user?.id) return refuse("Sign in again to attach a file.", 401);

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return refuse("Choose a file to attach.", 400);
  const problem = fileProblem(file);
  if (problem) return refuse(problem, 400);

  const field = (name: string) => {
    const value = form?.get(name);
    return typeof value === "string" ? value.trim() : "";
  };
  const sessionId = field("sessionId");
  const homeworkId = field("homeworkId");

  let folder: string | null = null;
  try {
    if (sessionId) {
      const scope = await tutorScope();
      const session = scope
        ? await prisma.teachingSession.findFirst({ where: ownedSessionWhere(scope.tutorId, sessionId), select: { id: true } })
        : null;
      if (session) folder = homeworkFolder.set(session.id);
    } else if (homeworkId) {
      // The same gate as the student's list: homework from a note the tutor
      // has not shared does not exist as far as the student can tell.
      const homework = await prisma.homework.findFirst({
        where: { id: homeworkId, studentId: user.id, lessonNote: { sharedWithParent: true } },
        select: { id: true },
      });
      if (homework) folder = homeworkFolder.handedIn(homework.id, user.id);
    }
  } catch (error) {
    if (isMissingSchema(error)) return refuse("Homework files are not switched on here yet.", 503);
    throw error;
  }
  if (!folder) return refuse("That homework is not yours to attach files to.", 404);

  // ponytail: a file removed before saving, or on a form never saved, stays in
  // storage. Sweep homework/ folders against the attachment columns if that
  // ever costs anything.
  const stored = await storeUpload(file, folder).catch(() => null);
  if (!stored) return refuse("The upload failed. Try again.", 502);

  return Response.json({
    file: { url: stored.url, name: file.name.slice(0, 200), mime: file.type || "application/octet-stream", size: file.size },
  });
}
