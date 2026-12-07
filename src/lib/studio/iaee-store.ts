import "server-only";

import { prisma } from "@/lib/db";

import { revisionPlan } from "./iaee";

/**
 * The IA / EE document's rows: `IaEeDocument` (one per tutor-and-student pair
 * in practice; the newest is "the" document) and its `IaEeRevision` history.
 *
 * Shared by the Studio and by any between-lessons editor (tutor roster,
 * student classes): every writer goes through `writeIaEeDocument`, so the
 * history rule is the same wherever the text was typed. `body` is plain text —
 * see `documentText` in `./iaee`.
 *
 * Callers authorise first and pass the pair they derived server-side. Every
 * function here throws Prisma's P2021 until phase14 is applied; callers catch
 * it with `isStudioNotMigrated` and degrade.
 */

export type IaEePair = { tutorId: string; studentId: string };

export function currentIaEeDocument(pair: IaEePair) {
  return prisma.iaEeDocument.findFirst({
    where: { tutorId: pair.tutorId, studentId: pair.studentId },
    orderBy: { updatedAt: "desc" },
    select: { id: true, title: true, body: true, updatedAt: true },
  });
}

/**
 * Write the text, and the history with it.
 *
 * A first write with nothing in it creates nothing — opening the panel is not
 * starting an essay. An unchanged body writes no revision. `force` makes a
 * new revision regardless of the coalescing window (a restore is its own
 * entry in the history, never folded into the typing before it).
 */
export async function writeIaEeDocument(
  pair: IaEePair,
  draft: { title: string; body: string },
  authorUserId: string,
  options: { now?: Date; force?: boolean } = {},
): Promise<string | null> {
  const now = options.now ?? new Date();
  const title = draft.title.slice(0, 200);
  const body = draft.body;
  const doc = await currentIaEeDocument(pair);

  if (!doc) {
    if (!body.trim() && !title.trim()) return null;
    const created = await prisma.iaEeDocument.create({
      data: {
        tutorId: pair.tutorId,
        studentId: pair.studentId,
        title,
        body,
        revisions: { create: { body, authorUserId } },
      },
      select: { id: true },
    });
    return created.id;
  }

  if (doc.body === body && doc.title === title && !options.force) return doc.id;

  await prisma.iaEeDocument.update({ where: { id: doc.id }, data: { title, body } });
  if (doc.body === body && !options.force) return doc.id;

  const last = await prisma.iaEeRevision.findFirst({
    where: { documentId: doc.id },
    orderBy: { createdAt: "desc" },
    select: { id: true, createdAt: true, authorUserId: true },
  });
  if (!options.force && last && revisionPlan(last, authorUserId, now) === "update") {
    await prisma.iaEeRevision.update({ where: { id: last.id }, data: { body } });
  } else {
    await prisma.iaEeRevision.create({ data: { documentId: doc.id, body, authorUserId } });
  }
  return doc.id;
}

export const REVISIONS_SHOWN = 50;

/** The history, newest first, with who wrote each entry. */
export async function iaEeRevisions(pair: IaEePair) {
  const doc = await currentIaEeDocument(pair);
  if (!doc) return [];
  return prisma.iaEeRevision.findMany({
    where: { documentId: doc.id },
    orderBy: { createdAt: "desc" },
    take: REVISIONS_SHOWN,
    select: {
      id: true,
      body: true,
      createdAt: true,
      author: { select: { firstName: true, lastName: true } },
    },
  });
}

/**
 * Put an old revision back as the current text.
 *
 * The revision must belong to THIS pair's document — the id is a claim from
 * the browser and the `where` is the check. Returns the restored body, or null
 * when the id is not theirs.
 */
export async function restoreIaEeRevision(
  pair: IaEePair,
  revisionId: string,
  authorUserId: string,
): Promise<{ title: string; body: string } | null> {
  const revision = await prisma.iaEeRevision.findFirst({
    where: { id: revisionId, document: { tutorId: pair.tutorId, studentId: pair.studentId } },
    select: { body: true, document: { select: { title: true } } },
  });
  if (!revision) return null;
  await writeIaEeDocument(pair, { title: revision.document.title, body: revision.body }, authorUserId, {
    force: true,
  });
  return { title: revision.document.title, body: revision.body };
}
