"use server";

import { constants as fsConstants, promises as fs } from "node:fs";
import path from "node:path";

import type { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getAffectedPathsForAsset } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets } from "@/lib/cache/revalidation";
import { prisma } from "@/lib/db";
import { getPrivateUploadDir, getUploadDir, optimiseImage, safeFolder } from "@/lib/uploads";
import { PARTICIPANT_UPLOAD_ROOTS, PRIVATE_UPLOAD_ROOTS, uploadKeyOf } from "@/lib/uploads-privacy";
import {
  UNFILED,
  folderOfKey,
  formatBytes,
  isListableAsset,
  weightVerdict,
  type MediaActionResult,
} from "@/lib/media/assets";

import { AccessDeniedError, isUnmigratedSchemaError, requireCapability, requireConfirmed, type StaffContext } from "../_lib/access";
import { AuditRequiredError, mutateAs } from "../_lib/audit";
import { rewriteAddressCopies, unrewritableMentions } from "../_lib/media-admin";
import { addressesMention, loadJsonUsage, type JsonUsage } from "./json-usage";

/**
 * The writes the media library makes: alt text, delete, re-optimise and move.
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

/** One click acts on at most this many files; each is read, re-encoded or checked in turn. */
const MAX_BATCH = 50;

const idsSchema = z
  .array(z.string().trim().min(1, "Which asset? The form sent an empty id."))
  .min(1, "Select at least one file.")
  .max(MAX_BATCH, `Do at most ${MAX_BATCH} files at a time.`);

const moveSchema = z.object({
  ids: idsSchema,
  folder: z
    .string({ message: "Name the folder." })
    .regex(/^[a-z0-9][a-z0-9-]*$/, "Name the folder with letters, numbers and dashes.")
    .max(60, "Keep the folder name under 60 characters.")
    .refine(
      (folder) => ![...PRIVATE_UPLOAD_ROOTS, ...PARTICIPANT_UPLOAD_ROOTS, UNFILED, "ibgram"].includes(folder),
      "That folder name is reserved. Pick another.",
    ),
  reason: z
    .string({ message: "Write a reason." })
    .trim()
    .min(8, "Write a reason of at least 8 characters — it goes on the audit trail."),
});

/** A batch answer: the summary, plus one line per file saying what happened to it. */
type BatchResult = MediaActionResult & { lines?: string[] };

/** The asset's own metadata object, whatever shape an older row stored. */
function metadataOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function previousKeysOf(value: unknown): string[] {
  const keys = metadataOf(value).previousKeys;
  return Array.isArray(keys) ? keys.filter((key): key is string => typeof key === "string") : [];
}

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

    // The page files the database cannot see. Unsearchable leaves today's
    // behaviour (the dialog already says they are not checked); a mention refuses.
    const keys = [asset.key, ...previousKeysOf(asset.metadata)];
    const json = await loadJsonUsage();
    if (json.status === "ready" && keys.some((key) => addressesMention(json.addresses, key))) {
      return { ok: false, error: `${asset.filename} is used by a page file or the site's code, so it was not deleted.` };
    }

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
    // Every name the file has had: a move leaves the old address as a second
    // link to the same bytes (see moveOne), and a delete removes both.
    if (asset.provider === "local") {
      for (const stored of keys) {
        const key = uploadKeyOf(stored);
        if (!key) continue;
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

/* ----------------------------------------------------------- re-optimise */

type Outcome = { line: string; before?: number; after?: number };

/**
 * One flagged image, made smaller IN PLACE: same path, same name, same format.
 *
 * Every reference to an asset is either its id (the foreign keys) or its
 * address pasted somewhere — body text, JSON page files, e-mails, other
 * people's sites. Keeping the address is the only way all of them keep
 * working, so the format is kept too: WebP bytes behind a .jpg address would
 * be served with the wrong content type.
 *
 * Re-encoding is lossy, so the original is copied outside the web root first
 * (`private-uploads/media-originals/<key>`, kept across deploys) and put back
 * if the record cannot be written.
 */
async function reoptimiseOne(ctx: StaffContext, id: string): Promise<Outcome> {
  const asset = await prisma.asset.findUnique({ where: { id } });
  if (!asset || !isListableAsset(asset)) return { line: "One of the selected files no longer exists." };
  const name = asset.filename;

  if (weightVerdict(asset) !== "heavy") return { line: `${name}: within the size budget, left as it is.` };
  if (asset.provider !== "local") {
    return { line: `${name}: stored on Cloudinary. This server cannot replace a Cloudinary file in place, so it was left as it is.` };
  }
  const key = uploadKeyOf(asset.key);
  if (!key) return { line: `${name}: its storage key cannot be read, so it was left as it is.` };

  const file = path.join(getUploadDir(), key);
  const original = await fs.readFile(file).catch(() => null);
  if (!original) return { line: `${name}: the file is missing from the upload folder.` };

  const result = await optimiseImage(new File([new Uint8Array(original)], asset.filename, { type: asset.mimeType }), {
    keepFormat: true,
  });
  if (result === "no-sharp") return { line: `${name}: this server cannot resize images, so it was left as it is.` };
  if (!result) return { line: `${name}: cannot be made smaller without changing its format, so it was left as it is.` };
  const smaller = Buffer.from(await result.file.arrayBuffer());

  const backup = path.join(getPrivateUploadDir(), "media-originals", key);
  // Written beside the original and renamed over it, so a reader never sees half a file.
  const temp = `${file}.${process.pid}-${Date.now()}.tmp`;
  try {
    await fs.mkdir(path.dirname(backup), { recursive: true });
    await fs.copyFile(file, backup);
    await fs.writeFile(temp, smaller);
    await fs.rename(temp, file);
  } catch {
    await fs.rm(temp, { force: true });
    return { line: `${name}: the smaller copy could not be written, so the original was left as it is.` };
  }

  try {
    const updated = await mutateAs(ctx, {
      action: "asset.reoptimise",
      entityType: "Asset",
      entityId: id,
      before: { sizeBytes: asset.sizeBytes, width: asset.width, height: asset.height },
      after: { sizeBytes: smaller.length, width: result.width, height: result.height },
      metadata: { filename: name, key: asset.key, bytesBefore: original.length, bytesAfter: smaller.length, backup: `media-originals/${key}` },
      // Compare-and-swap on the key: a file moved meanwhile is not this file any more.
      run: (tx) =>
        tx.asset.updateMany({
          where: { id, key: asset.key },
          data: { sizeBytes: smaller.length, width: result.width, height: result.height },
        }),
    });
    if (updated.count === 0) {
      await fs.copyFile(backup, file);
      return { line: `${name}: changed by somebody else meanwhile, so the original was put back. Reload and try again.` };
    }
  } catch (caught) {
    // No record of the change, so the file goes back to what the record describes.
    await fs.copyFile(backup, file).catch(() => {});
    return { line: `${name}: ${describe(caught)} The original was put back.` };
  }

  return { line: `${name}: ${formatBytes(original.length)} → ${formatBytes(smaller.length)}.`, before: original.length, after: smaller.length };
}

/**
 * Re-optimise one or more images flagged as too heavy. Not reason-gated, like
 * alt text: the address, format and look stay the same, the original is kept,
 * and every file is still written to the audit trail.
 */
export async function reoptimiseAssetsAction(form: FormData): Promise<BatchResult> {
  try {
    const ctx = await requireCapability("media.manage");
    const parsed = idsSchema.safeParse(form.getAll("id").map(String));
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That is not valid." };

    const ids = [...new Set(parsed.data)];
    const lines: string[] = [];
    let done = 0;
    let before = 0;
    let after = 0;
    for (const id of ids) {
      const outcome = await reoptimiseOne(ctx, id);
      lines.push(outcome.line);
      if (outcome.after !== undefined) {
        done += 1;
        before += outcome.before ?? 0;
        after += outcome.after;
      }
    }

    if (done === 0) return { ok: false, error: "Nothing was re-optimised.", lines };
    revalidatePath(PATH);
    applyRevalidationTargets(getAffectedPathsForAsset());
    return {
      ok: true,
      message: `Re-optimised ${done} of ${ids.length}: ${formatBytes(before)} → ${formatBytes(after)}.`,
      lines,
    };
  } catch (caught) {
    if (isNextControlFlow(caught)) throw caught;
    return { ok: false, error: describe(caught) };
  }
}

/* ------------------------------------------------------------------ move */

/**
 * One file into another folder.
 *
 * What points at an asset, and what happens to it:
 *   - its id (every foreign key the usage column counts) — follows the row, nothing to change;
 *   - an exact copy of its address in a photo or link column — rewritten in the same transaction;
 *   - its address inside body text, JSON columns, JSON page files or the site's code — the move
 *     is REFUSED, because those are not rewritten from here;
 *   - the page-file search not finished or failed — refused: where it is used is unknown.
 *
 * The old address is kept as a second link to the same bytes, and remembered in
 * the row's metadata so a later delete removes it too. Pages cached before the
 * move, e-mails already sent and links from other sites therefore keep working.
 * Local files only: moving a Cloudinary file needs the account's API secret.
 */
async function moveOne(ctx: StaffContext, id: string, folder: string, reason: string, json: JsonUsage): Promise<Outcome & { moved?: boolean }> {
  const asset = await prisma.asset.findUnique({ where: { id } });
  if (!asset || !isListableAsset(asset)) return { line: "One of the selected files no longer exists." };
  const name = asset.filename;

  if (asset.provider !== "local") {
    return { line: `${name}: stored on Cloudinary. Moving it needs the Cloudinary API secret, which this server does not hold.` };
  }
  const oldKey = uploadKeyOf(asset.key);
  if (!oldKey) return { line: `${name}: its storage key cannot be read, so it was not moved.` };
  if (folderOfKey(oldKey) === folder) return { line: `${name}: already in ${folder}.` };

  if (json.status !== "ready") {
    return { line: `${name}: not moved. The page files could not be searched, so where it is used is not known. (${json.reason})` };
  }
  if (addressesMention(json.addresses, oldKey)) {
    return { line: `${name}: not moved. A page file or the site's code points at it, and those are not rewritten from here.` };
  }
  let mentions: string[];
  try {
    mentions = await unrewritableMentions(oldKey);
  } catch {
    return { line: `${name}: not moved. The database could not be searched for its address, so where it is used is not known.` };
  }
  if (mentions.length > 0) {
    return { line: `${name}: not moved. Its address is written into ${mentions.join(", ")}, which is not rewritten from here.` };
  }

  const newKey = `${folder}/${oldKey.split("/").pop()}`;
  const from = path.join(getUploadDir(), oldKey);
  const to = path.join(getUploadDir(), newKey);
  // Moving back to a folder it was in before: the name there is this file's own old address.
  const ownOldName = previousKeysOf(asset.metadata).some((stored) => uploadKeyOf(stored) === newKey);
  if (!ownOldName && (await fs.access(to).then(() => true, () => false))) {
    return { line: `${name}: not moved. ${folder} already has a file with that name.` };
  }
  if (!(await fs.access(from).then(() => true, () => false))) {
    return { line: `${name}: the file is missing from the upload folder, so it was not moved.` };
  }

  const temp = `${to}.${process.pid}-${Date.now()}.tmp`;
  try {
    await fs.mkdir(path.dirname(to), { recursive: true });
    // A hard link costs no space; a copy where the filesystem cannot link.
    // Renamed into place, so an old address being reused never goes missing.
    await fs.link(from, temp).catch(() => fs.copyFile(from, temp, fsConstants.COPYFILE_EXCL));
    await fs.rename(temp, to);
  } catch {
    await fs.rm(temp, { force: true });
    return { line: `${name}: the file could not be written into ${folder}, so it was not moved.` };
  }

  const newUrl = asset.url.endsWith(oldKey) ? `${asset.url.slice(0, -oldKey.length)}${newKey}` : `/api/media/${newKey}`;
  const metadata = metadataOf(asset.metadata);
  try {
    const updated = await mutateAs(ctx, {
      action: "asset.move",
      entityType: "Asset",
      entityId: id,
      reason,
      before: { key: asset.key, url: asset.url },
      after: { key: newKey, url: newUrl },
      metadata: { filename: name, folder },
      run: async (tx) => {
        const row = await tx.asset.updateMany({
          // Compare-and-swap: moved or re-keyed by somebody else meanwhile means no match.
          where: { id, key: asset.key },
          data: {
            key: newKey,
            url: newUrl,
            metadata: {
              ...metadata,
              previousKeys: [...previousKeysOf(metadata).filter((stored) => uploadKeyOf(stored) !== newKey), asset.key],
            } as Prisma.InputJsonObject,
          },
        });
        const rewritten = row.count > 0 ? await rewriteAddressCopies(tx, oldKey, newKey) : 0;
        return { count: row.count, rewritten };
      },
    });
    if (updated.count === 0) {
      if (!ownOldName) await fs.unlink(to).catch(() => {});
      return { line: `${name}: changed by somebody else meanwhile, so it was not moved. Reload and try again.` };
    }
    const copies = updated.rewritten > 0 ? ` ${updated.rewritten} saved ${updated.rewritten === 1 ? "link was" : "links were"} updated.` : "";
    return { line: `${name}: moved to ${folder}.${copies}`, moved: true };
  } catch (caught) {
    // Nothing was recorded, so the new name goes; the file was never taken from its old one.
    if (!ownOldName) await fs.unlink(to).catch(() => {});
    return { line: `${name}: ${describe(caught)}` };
  }
}

/** Move one or more files into a folder. Reason-gated: it changes public addresses. */
export async function moveAssetsAction(form: FormData): Promise<BatchResult> {
  try {
    const parsed = moveSchema.safeParse({
      ids: form.getAll("id").map(String),
      folder: safeFolder(String(form.get("folder") ?? ""), ""),
      reason: String(form.get("reason") ?? ""),
    });
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That is not valid." };

    const { folder, reason } = parsed.data;
    const ctx = await requireConfirmed("media.manage", reason);
    // Waits for the page-file search: a move must know, not guess.
    const json = await loadJsonUsage();

    const ids = [...new Set(parsed.data.ids)];
    const lines: string[] = [];
    let moved = 0;
    for (const id of ids) {
      const outcome = await moveOne(ctx, id, folder, reason, json);
      lines.push(outcome.line);
      if (outcome.moved) moved += 1;
    }

    if (moved === 0) return { ok: false, error: "Nothing was moved.", lines };
    revalidatePath(PATH);
    applyRevalidationTargets(getAffectedPathsForAsset());
    return { ok: true, message: `Moved ${moved} of ${ids.length} to ${folder}.`, lines };
  } catch (caught) {
    if (isNextControlFlow(caught)) throw caught;
    return { ok: false, error: describe(caught) };
  }
}
