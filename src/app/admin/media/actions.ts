"use server";

import { promises as fs } from "node:fs";
import path from "node:path";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { getUploadDir } from "@/lib/uploads";
import { uploadKeyOf } from "@/lib/uploads-privacy";
import { isListableAsset, type MediaActionResult } from "@/lib/media/assets";

import { AccessDeniedError, isUnmigratedSchemaError, requireCapability, requireConfirmed } from "../_lib/access";
import { AuditRequiredError, mutateAs } from "../_lib/audit";

/**
 * The two writes the media library makes.
 *
 * Neither throws. A thrown server action reaches the browser as an opaque
 * digest in production, so "that asset is referenced now" would arrive as
 * "An error occurred in the Server Components render" and the person who just
 * clicked would not know whether it landed.
 *
 * The delete is the one that needs care, and it carries three separate guards
 * because an asset referenced only from a JSON content file looks exactly like
 * an orphan from here:
 *
 *   1. `requireConfirmed` — the capability plus a typed reason of at least
 *      eight characters, written onto the audit row.
 *   2. A compare-and-swap in the Prisma `where`: the delete only matches while
 *      every foreign key still points elsewhere. If something started using
 *      the asset between the page render and the click, zero rows match and
 *      the answer is "it is in use now", not a broken image on a live page.
 *   3. The file is unlinked only AFTER the transaction commits. The reverse
 *      order loses the file to a rolled-back transaction.
 */

/** Every Zod rule carries its own message; the bundled version renders "Invalid input" otherwise. */
const altSchema = z.object({
  id: z.string().min(1, "Which asset? The form did not send an id."),
  altText: z
    .string({ message: "Alt text must be text." })
    .max(500, "Alt text must be 500 characters or fewer.")
    .transform((value) => value.trim()),
});

const deleteSchema = z.object({
  id: z.string().min(1, "Which asset? The form did not send an id."),
  reason: z
    .string({ message: "Write a reason." })
    .trim()
    .min(8, "Write a reason of at least 8 characters — it goes on the audit trail."),
  confirm: z.literal("DELETE", {
    message: 'Type DELETE exactly to confirm. Deleting an asset cannot be undone.',
  }),
});

function isNextControlFlow(error: unknown): boolean {
  const digest = (error as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && digest.startsWith("NEXT_");
}

function describe(caught: unknown): string {
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters — it goes on the audit trail."
      : "You do not have the capability to change media.";
  }
  if (isUnmigratedSchemaError(caught)) {
    return "The media tables are not on this environment yet — the migration has not run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong. Nothing was changed.";
}

const PATH = "/admin/media";

/**
 * Save (or clear) one asset's alt text.
 *
 * Not reason-gated: an image with no alt text is an accessibility defect and a
 * lost SEO signal, and putting a confirmation dialog in front of fixing one is
 * how a hundred of them stay unfixed.
 */
export async function saveAltTextAction(form: FormData): Promise<MediaActionResult> {
  try {
    const ctx = await requireCapability("media.manage");
    const parsed = altSchema.safeParse({
      id: String(form.get("id") ?? ""),
      altText: String(form.get("altText") ?? ""),
    });
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That is not valid." };

    const { id, altText } = parsed.data;
    const before = await prisma.asset.findUnique({
      where: { id },
      select: { id: true, key: true, url: true, altText: true },
    });
    // 404-shaped, like the rest of the console: a staff member must not learn
    // that an id they are not allowed to see exists.
    if (!before || !isListableAsset(before)) return { ok: false, error: "No such asset." };
    if ((before.altText ?? "") === altText) return { ok: true, message: "Alt text unchanged." };

    const updated = await mutateAs(ctx, {
      action: "asset.alt_text",
      entityType: "Asset",
      entityId: id,
      before: { altText: before.altText },
      after: { altText: altText || null },
      run: (tx) =>
        tx.asset.updateMany({
          // Compare-and-swap: only overwrite the value this edit was based on,
          // so two people fixing the same image do not silently clobber each
          // other.
          where: { id, altText: before.altText },
          data: { altText: altText || null },
        }),
    });

    if (updated.count === 0) {
      return { ok: false, error: "Somebody else changed this alt text first. Reload and try again." };
    }

    revalidatePath(PATH);
    return { ok: true, message: altText ? "Alt text saved." : "Alt text cleared." };
  } catch (caught) {
    if (isNextControlFlow(caught)) throw caught;
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Delete one unreferenced asset.
 *
 * Deliberately one at a time. "Clean up 340 orphans" is the feature everybody
 * asks for and it is the one that takes a live page's hero image with it,
 * because this process can only see the references the DATABASE holds — not
 * the ones in the JSON content files the live landing pages are rendered from.
 */
export async function deleteOrphanAssetAction(form: FormData): Promise<MediaActionResult> {
  try {
    const parsed = deleteSchema.safeParse({
      id: String(form.get("id") ?? ""),
      reason: String(form.get("reason") ?? ""),
      confirm: String(form.get("confirm") ?? ""),
    });
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That is not valid." };

    const { id, reason } = parsed.data;
    const ctx = await requireConfirmed("media.manage", reason);

    const asset = await prisma.asset.findUnique({ where: { id } });
    if (!asset || !isListableAsset(asset)) return { ok: false, error: "No such asset." };

    const deleted = await mutateAs(ctx, {
      action: "asset.delete_orphan",
      entityType: "Asset",
      entityId: id,
      reason,
      before: asset,
      after: null,
      metadata: { filename: asset.filename, key: asset.key, provider: asset.provider },
      run: (tx) =>
        tx.asset.deleteMany({
          // The guard is the WHERE, not an `if` above it: between the render
          // that said "unreferenced" and this click, somebody may have picked
          // the image for a blog post. Then no row matches and nothing is lost.
          where: {
            id,
            blogFeaturedImages: { none: {} },
            blogOgImages: { none: {} },
            generatedPageOgImages: { none: {} },
            homepageSectionMedia: { none: {} },
            testimonialImages: { none: {} },
            successStoryImages: { none: {} },
            tutorReviewImages: { none: {} },
            tutorAssets: { none: {} },
            csvImports: { none: {} },
          },
        }),
    });

    if (deleted.count === 0) {
      return { ok: false, error: "That asset is referenced now, so it was not deleted. Reload the list." };
    }

    // After the commit, and best-effort: the row is the record, the file is a
    // copy. A failed unlink leaves a byte on disk; a failed row delete after a
    // successful unlink leaves a broken image on a live page.
    if (asset.provider === "local") {
      const key = uploadKeyOf(asset.key);
      if (key) {
        await fs.unlink(path.join(getUploadDir(), key)).catch(() => {
          // The file may already be gone, or never have been written locally.
        });
      }
    }

    revalidatePath(PATH);
    return { ok: true, message: `Deleted ${asset.filename}.` };
  } catch (caught) {
    if (isNextControlFlow(caught)) throw caught;
    return { ok: false, error: describe(caught) };
  }
}
