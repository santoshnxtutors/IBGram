import "server-only";

import { prisma } from "@/lib/db";
import { isStudioNotMigrated } from "@/lib/studio/provision";
import { documentText } from "@/lib/tutor/iaee-text";

/**
 * A student's IA / EE documents between lessons — read-only.
 *
 * `studentId` is the signed-in user's id, taken from `getServerUser()` by the
 * caller and never from the URL; every query is scoped by it, so a `?doc=` that
 * belongs to somebody else simply opens their first document instead. There is
 * no student write: `iaee-store` offers only the tutor-and-student pair writer,
 * and the tutor's roster rule (`allows(entry, "add-note")`) has no student twin.
 */

export type StudentIaEeView = {
  documents: Array<{ id: string; title: string; tutorName: string; updatedAt: Date }>;
  open: {
    id: string;
    title: string;
    tutorName: string;
    text: string;
    revisions: Array<{ id: string; createdAt: Date; author: string; preview: string }>;
  } | null;
};

export async function loadStudentIaEe(
  studentId: string,
  openId: string | null,
): Promise<StudentIaEeView | "not-migrated"> {
  try {
    const rows = await prisma.iaEeDocument.findMany({
      where: { studentId },
      orderBy: { updatedAt: "desc" },
      take: 50,
      select: { id: true, title: true, updatedAt: true, tutor: { select: { displayName: true } } },
    });
    const documents = rows.map((row) => ({
      id: row.id,
      title: row.title,
      tutorName: row.tutor.displayName,
      updatedAt: row.updatedAt,
    }));

    const chosen = documents.find((doc) => doc.id === openId) ?? documents[0];
    if (!chosen) return { documents, open: null };

    const [doc, revisions] = await Promise.all([
      prisma.iaEeDocument.findFirst({ where: { id: chosen.id, studentId }, select: { body: true } }),
      prisma.iaEeRevision.findMany({
        where: { documentId: chosen.id, document: { studentId } },
        orderBy: { createdAt: "desc" },
        take: 30,
        select: {
          id: true,
          createdAt: true,
          body: true,
          authorUserId: true,
          author: { select: { firstName: true, lastName: true } },
        },
      }),
    ]);
    if (!doc) return { documents, open: null };

    return {
      documents,
      open: {
        id: chosen.id,
        title: chosen.title,
        tutorName: chosen.tutorName,
        text: documentText(doc.body),
        revisions: revisions.map((rev) => ({
          id: rev.id,
          createdAt: rev.createdAt,
          author:
            rev.authorUserId === studentId
              ? "You"
              : !rev.authorUserId
                ? "A deleted account"
                : [rev.author?.firstName, rev.author?.lastName].filter(Boolean).join(" ").trim() || chosen.tutorName,
          preview: documentText(rev.body).slice(0, 160),
        })),
      },
    };
  } catch (caught) {
    if (isStudioNotMigrated(caught)) return "not-migrated";
    throw caught;
  }
}
