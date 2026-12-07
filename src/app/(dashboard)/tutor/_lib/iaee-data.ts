import { prisma } from "@/lib/db";
import { allows } from "@/lib/tutor/roster-scope";
import { documentText } from "@/lib/tutor/iaee-text";

import { isMissingSchema, scopedStudent } from "./t5-data";

export type IaEeListItem = { id: string; title: string; updatedAt: Date };

export type IaEeOpen = {
  id: string;
  title: string;
  text: string;
  /** ISO, sent back on save so a Studio edit in between is not overwritten. */
  version: string;
  revisions: Array<{ id: string; createdAt: Date; author: string; preview: string }>;
};

export type IaEeView = {
  studentName: string;
  studentId: string;
  writable: boolean;
  documents: IaEeListItem[];
  open: IaEeOpen | null;
};

/**
 * The IA / EE documents this tutor keeps with one student, and the one open.
 *
 * Null for a student who is not this tutor's. `"not-migrated"` before phase 14
 * (P2021 on `IaEeDocument`), which the page renders as such rather than a 500.
 */
export async function loadIaEe(studentId: string, openId: string | null): Promise<IaEeView | "not-migrated" | null> {
  const scoped = await scopedStudent(studentId);
  if (!scoped) return null;
  const { viewer, entry } = scoped;

  try {
    const documents = await prisma.iaEeDocument.findMany({
      // Both halves: this tutor AND the student that survived the scoping.
      where: { tutorId: viewer.tutorId, studentId: entry.id },
      orderBy: { updatedAt: "desc" },
      take: 50,
      select: { id: true, title: true, updatedAt: true },
    });

    const chosen = documents.find((doc) => doc.id === openId) ?? documents[0];
    let open: IaEeOpen | null = null;
    if (chosen) {
      const [doc, revisions] = await Promise.all([
        prisma.iaEeDocument.findFirst({
          where: { id: chosen.id, tutorId: viewer.tutorId, studentId: entry.id },
          select: { id: true, title: true, body: true, updatedAt: true },
        }),
        prisma.iaEeRevision.findMany({
          where: { documentId: chosen.id },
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
      if (doc) {
        open = {
          id: doc.id,
          title: doc.title,
          text: documentText(doc.body),
          version: doc.updatedAt.toISOString(),
          revisions: revisions.map((rev) => ({
            id: rev.id,
            createdAt: rev.createdAt,
            author:
              rev.authorUserId === viewer.userId
                ? "You"
                : [rev.author?.firstName, rev.author?.lastName].filter(Boolean).join(" ").trim() ||
                  (rev.authorUserId ? entry.displayName : "A deleted account"),
            preview: documentText(rev.body).slice(0, 160),
          })),
        };
      }
    }

    return {
      studentName: entry.displayName,
      studentId: entry.id,
      writable: allows(entry, "add-note"),
      documents,
      open,
    };
  } catch (caught) {
    if (isMissingSchema(caught)) return "not-migrated";
    throw caught;
  }
}
