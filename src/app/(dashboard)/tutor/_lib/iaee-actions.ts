"use server";

/**
 * IA / EE documents, edited between lessons from the tutor's roster.
 *
 * Every write re-resolves the tutor from the session and the student through
 * the roster scope; a document id from the form is only ever the second half
 * of a lookup that also carries this tutor's id. A past student's documents
 * are read-only, the same rule as their lesson notes.
 *
 * Every save appends an `IaEeRevision`, and a restore is a save of an older
 * body — the history only grows, so a restore can itself be undone.
 */

import { randomInt, randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { allows } from "@/lib/tutor/roster-scope";
import { MAX_IAEE_TEXT, nextBody } from "@/lib/tutor/iaee-text";

import { isMissingSchema, scopedStudent } from "./t5-data";

type Result = { ok: true; message: string; id?: string } | { ok: false; error: string };

const id = (what: string) =>
  z.string({ message: `Which ${what}?` }).trim().min(1, { message: `Which ${what}?` }).max(64, { message: `That ${what} id is not valid.` });

const title = z
  .string({ message: "Give the document a title." })
  .trim()
  .min(1, { message: "Give the document a title." })
  .max(200, { message: "Keep the title under 200 characters." });

const createSchema = z.object({ studentId: id("student"), title });
const saveSchema = z.object({
  documentId: id("document"),
  title,
  text: z.string({ message: "The document text is missing." }).max(MAX_IAEE_TEXT, { message: "That document is too long to save in one go." }),
  version: z.string({ message: "Reload the document before saving." }).min(1, { message: "Reload the document before saving." }),
});
const restoreSchema = z.object({ revisionId: id("draft") });

const NOT_MIGRATED = "IA / EE documents are not switched on in this environment yet.";
const fresh = () => ({ id: randomUUID().slice(0, 32), nonce: randomInt(1, 2 ** 31 - 1) });

function problem(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Please check the form.";
}

function refresh(studentId: string): void {
  revalidatePath(`/tutor/students/${studentId}/documents`);
}

/** The document, if it is this tutor's and its student still on their roster with write access. */
async function writableDocument(documentId: string) {
  const doc = await prisma.iaEeDocument.findUnique({
    where: { id: documentId },
    select: { id: true, tutorId: true, studentId: true, body: true, updatedAt: true },
  });
  if (!doc) return null;
  const scoped = await scopedStudent(doc.studentId);
  if (!scoped || scoped.viewer.tutorId !== doc.tutorId) return null;
  return { doc, scoped, writable: allows(scoped.entry, "add-note") };
}

export async function createIaEeDocumentAction(form: FormData): Promise<Result> {
  const parsed = createSchema.safeParse({ studentId: form.get("studentId") ?? "", title: form.get("title") ?? "" });
  if (!parsed.success) return { ok: false, error: problem(parsed.error) };

  const scoped = await scopedStudent(parsed.data.studentId);
  if (!scoped) return { ok: false, error: "That student is not on your roster." };
  if (!allows(scoped.entry, "add-note")) return { ok: false, error: "This student has finished with you, so their record is read-only." };

  try {
    const created = await prisma.iaEeDocument.create({
      data: { tutorId: scoped.viewer.tutorId, studentId: scoped.entry.id, title: parsed.data.title },
      select: { id: true },
    });
    refresh(scoped.entry.id);
    return { ok: true, message: "Document started.", id: created.id };
  } catch (caught) {
    if (isMissingSchema(caught)) return { ok: false, error: NOT_MIGRATED };
    return { ok: false, error: "We could not start the document. Please try again." };
  }
}

export async function saveIaEeDocumentAction(form: FormData): Promise<Result> {
  const parsed = saveSchema.safeParse({
    documentId: form.get("documentId") ?? "",
    title: form.get("title") ?? "",
    text: form.get("text") ?? "",
    version: form.get("version") ?? "",
  });
  if (!parsed.success) return { ok: false, error: problem(parsed.error) };

  try {
    const found = await writableDocument(parsed.data.documentId);
    if (!found) return { ok: false, error: "That document is not one of yours." };
    if (!found.writable) return { ok: false, error: "This student has finished with you, so their documents are read-only." };

    const body = nextBody(found.doc.body, parsed.data.text, fresh);
    const saved = await prisma.$transaction(async (tx) => {
      // Compare-and-swap on the version the editor loaded: a save from the
      // Studio in between is reported, never silently overwritten.
      const applied = await tx.iaEeDocument.updateMany({
        where: { id: found.doc.id, tutorId: found.doc.tutorId, updatedAt: new Date(parsed.data.version) },
        data: { title: parsed.data.title, body },
      });
      if (applied.count === 0) return false;
      await tx.iaEeRevision.create({
        data: { documentId: found.doc.id, body, authorUserId: found.scoped.viewer.userId },
      });
      return true;
    });
    if (!saved) {
      return { ok: false, error: "This document changed since you opened it (perhaps in the Studio). Reload, then save again." };
    }
    refresh(found.doc.studentId);
    return { ok: true, message: "Saved. This draft is in the history below." };
  } catch (caught) {
    if (isMissingSchema(caught)) return { ok: false, error: NOT_MIGRATED };
    return { ok: false, error: "We could not save the document. Please try again." };
  }
}

export async function restoreIaEeRevisionAction(form: FormData): Promise<Result> {
  const parsed = restoreSchema.safeParse({ revisionId: form.get("revisionId") ?? "" });
  if (!parsed.success) return { ok: false, error: problem(parsed.error) };

  try {
    const revision = await prisma.iaEeRevision.findUnique({
      where: { id: parsed.data.revisionId },
      select: { documentId: true, body: true, createdAt: true },
    });
    if (!revision) return { ok: false, error: "That draft no longer exists." };
    const found = await writableDocument(revision.documentId);
    if (!found) return { ok: false, error: "That document is not one of yours." };
    if (!found.writable) return { ok: false, error: "This student has finished with you, so their documents are read-only." };

    await prisma.$transaction([
      prisma.iaEeDocument.update({ where: { id: found.doc.id }, data: { body: revision.body } }),
      prisma.iaEeRevision.create({
        data: { documentId: found.doc.id, body: revision.body, authorUserId: found.scoped.viewer.userId },
      }),
    ]);
    refresh(found.doc.studentId);
    return {
      ok: true,
      message: `Restored the draft from ${revision.createdAt.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}. The version it replaced is still in the history.`,
    };
  } catch (caught) {
    if (isMissingSchema(caught)) return { ok: false, error: NOT_MIGRATED };
    return { ok: false, error: "We could not restore that draft. Please try again." };
  }
}
