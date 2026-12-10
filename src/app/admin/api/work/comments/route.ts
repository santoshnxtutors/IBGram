import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { tableReady } from "@/lib/admin/schema-ready";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { prisma } from "@/lib/db";
import { PRIVATE_ROOT } from "@/lib/documents/private-root";

import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi, type StaffContext } from "../../../_lib/access";
import { mutateAs } from "../../../_lib/audit";
import { inTerritory } from "../../../_lib/record-scope";
import { isPlaceholderStaffId } from "../../../_lib/work";

export const dynamic = "force-dynamic";

/**
 * A comment on a work item, optionally carrying one proof file.
 *
 * A route rather than a server action because proof is usually a phone photo,
 * and a server action refuses any body over 1 MB.
 *
 * The file goes to storage/private under work-proof/<itemId>/, never public/:
 * a screenshot of a payment or a call log is somebody's personal data. It is
 * read back only through /admin/api/documents/<key>, which needs a capability
 * and logs the view.
 */

const MAX_BYTES = 10 * 1024 * 1024;

/**
 * The stored name takes its extension from this map, never from the uploader's
 * filename: the documents route picks the Content-Type it serves from the key's
 * extension, so a file called "proof.html" must not be stored as one.
 */
const EXTENSION_BY_TYPE: Readonly<Record<string, string>> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "application/pdf": ".pdf",
};

const fieldsSchema = z.object({
  // Also a path segment of the stored key, hence the strict alphabet.
  workItemId: z
    .string({ message: "Which item is this about?" })
    .trim()
    .regex(/^[A-Za-z0-9_-]{1,64}$/, { message: "Which item is this about?" }),
  body: z
    .string({ message: "A comment must be text." })
    .trim()
    .max(2000, { message: "Keep a comment under 2000 characters." }),
});

/**
 * Whose items a person may comment on: their own, ones they handed on, the
 * unassigned ones, and anybody's for someone who supervises (people.edit).
 */
function mayComment(ctx: StaffContext, item: { assigneeId: string | null; handedFromId: string | null }): boolean {
  return (
    item.assigneeId === null ||
    item.assigneeId === ctx.staffId ||
    item.handedFromId === ctx.staffId ||
    ctx.capabilities.has("people.edit")
  );
}

/** Kept for display only; the stored key never uses it. */
function displayName(name: string): string {
  return name.replace(/[^\w.\- ()]+/g, "").trim().slice(0, 120) || "proof";
}

export async function POST(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("leads.manage");
  if (isResponse(ctx)) return ctx;

  if (!(await tableReady("WorkComment"))) {
    return jsonNoStore(
      { ok: false, error: "Comments need the phase15 database migration, which has not been applied yet. Nothing was saved." },
      { status: 503 },
    );
  }

  const form = await request.formData().catch(() => null);
  if (!form) return jsonNoStore({ ok: false, error: "Send the comment as a form." }, { status: 400 });

  const parsed = fieldsSchema.safeParse({ workItemId: form.get("workItemId"), body: form.get("body") ?? "" });
  if (!parsed.success) {
    return jsonNoStore(
      { ok: false, error: parsed.error.issues[0]?.message ?? "Check the comment and try again." },
      { status: 400 },
    );
  }
  const { workItemId, body } = parsed.data;

  const upload = form.get("file");
  const file = upload instanceof File && upload.size > 0 ? upload : null;
  if (!body && !file) return jsonNoStore({ ok: false, error: "Write a comment or attach a file." }, { status: 400 });

  let extension: string | null = null;
  if (file) {
    extension = Object.hasOwn(EXTENSION_BY_TYPE, file.type) ? EXTENSION_BY_TYPE[file.type]! : null;
    if (!extension) {
      return jsonNoStore({ ok: false, error: "Attach a photo (JPEG, PNG or WebP) or a PDF." }, { status: 415 });
    }
    if (file.size > MAX_BYTES) return jsonNoStore({ ok: false, error: "Keep the file under 10 MB." }, { status: 413 });
  }

  const item = await prisma.workItem.findUnique({
    where: { id: workItemId },
    select: { id: true, assigneeId: true, handedFromId: true },
  });
  // The same answer for "no such item", "not yours to comment on" and "outside
  // your reach" (own/team): a supervisor's `people.edit` does not widen reach.
  if (!item || !mayComment(ctx, item) || !(await inTerritory(ctx, "workItem", item.id))) {
    return jsonNoStore({ ok: false, error: "That item no longer exists." }, { status: 404 });
  }

  const key = file && extension ? `work-proof/${item.id}/${Date.now()}-${randomUUID()}${extension}` : null;
  const stored = key ? path.join(PRIVATE_ROOT, ...key.split("/")) : null;

  try {
    if (file && stored) {
      await mkdir(path.dirname(stored), { recursive: true });
      await writeFile(stored, Buffer.from(await file.arrayBuffer()));
    }

    const comment = await mutateAs(ctx, {
      action: file ? "work.proof" : "work.comment",
      entityType: "WorkItem",
      entityId: item.id,
      metadata: { attachmentType: file?.type ?? null, attachmentSize: file?.size ?? null },
      run: (tx) =>
        tx.workComment.create({
          data: {
            workItemId: item.id,
            // The cutover owner's `env:` id has no StaffMember row to point at;
            // the label still says who wrote it.
            authorId: isPlaceholderStaffId(ctx.staffId) ? null : ctx.staffId,
            authorLabel: ctx.username,
            body,
            attachmentKey: key,
            attachmentName: file ? displayName(file.name) : null,
            attachmentType: file?.type ?? null,
            attachmentSize: file?.size ?? null,
          },
          select: { id: true },
        }),
    });

    return jsonNoStore({ ok: true, id: comment.id, message: file ? "Proof attached." : "Comment added." });
  } catch (error) {
    // A file with no row is unreachable and nobody would ever delete it.
    if (stored) await unlink(stored).catch(() => undefined);
    console.error("[work] could not save a comment:", error);
    return jsonNoStore({ ok: false, error: "The comment could not be saved. Nothing was kept." }, { status: 500 });
  }
}
