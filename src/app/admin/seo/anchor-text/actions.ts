"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { prisma } from "@/lib/db";

import { AccessDeniedError, isMissingTableError, requireCapability, requireConfirmed } from "../../_lib/access";
import { AuditRequiredError, mutateAs } from "../../_lib/audit";
import { MAX_ANCHOR_LENGTH, normaliseAnchor, targetPathProblem, type SeoActionResult } from "./shared";

/**
 * Writing anchor-text variants.
 *
 * `"use server"` means this file may export async functions and NOTHING else.
 * The schemas below are module locals for that reason, and the pure rules live
 * in `./shared.ts` so the form, these actions and the tests agree.
 */

const ANCHORS = "/admin/seo/anchor-text";
const CLUSTERS = "/admin/seo/keyword-clusters";

/** Every rule carries its own message — the bundled zod says "Invalid input" otherwise. */
const variantSchema = z.object({
  id: z.string({ message: "Which variant?" }).trim(),
  anchorText: z
    .string({ message: "Write the anchor text." })
    .trim()
    .min(2, "An anchor needs at least 2 characters.")
    .max(MAX_ANCHOR_LENGTH, `Keep the anchor under ${MAX_ANCHOR_LENGTH} characters — it is link text, not a sentence.`),
  targetPath: z.string({ message: "A target path must be text." }).trim(),
  keywordClusterId: z.string({ message: "A cluster must be an id." }).trim(),
  weight: z
    .coerce
    .number({ message: "Weight must be a whole number." })
    .int("Weight must be a whole number.")
    .min(0, "Weight cannot be negative — use 0, or deactivate the variant.")
    .max(1000, "Keep weight at 1000 or below; it is a share, not a count."),
  isActive: z.boolean({ message: "Active must be yes or no." }),
});

const toggleSchema = z.object({
  id: z.string({ message: "Which variant?" }).trim().min(1, "Which variant?"),
  next: z.boolean({ message: "Active must be yes or no." }),
});

const deleteSchema = z.object({
  id: z.string({ message: "Which variant?" }).trim().min(1, "Which variant?"),
  reason: z
    .string({ message: "A reason is required." })
    .trim()
    .min(8, "Write a reason of at least 8 characters — it goes on the audit row."),
});

function firstProblem(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the form and try again.";
}

function describe(caught: unknown): string {
  const digest =
    typeof caught === "object" && caught !== null && typeof (caught as { digest?: unknown }).digest === "string"
      ? (caught as { digest: string }).digest
      : null;
  if (digest) {
    if (!digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")) throw caught;
    return "You do not have access to change anchor text.";
  }
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to change anchor text.";
  }
  if (isMissingTableError(caught)) {
    return "Anchor-text variants are not available on this environment yet — the migration has not run.";
  }
  // By CODE, never by message text. P2003 is the foreign key: the cluster this
  // variant names was deleted between the form rendering and the submit.
  if ((caught as { code?: unknown } | null)?.code === "P2003") {
    return "That cluster no longer exists. Reload the page and pick another, or leave the cluster unset.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function readVariant(form: FormData) {
  return variantSchema.safeParse({
    id: form.get("id") ?? "",
    anchorText: form.get("anchorText") ?? "",
    targetPath: form.get("targetPath") ?? "",
    keywordClusterId: form.get("keywordClusterId") ?? "",
    weight: form.get("weight") ?? 1,
    // An unchecked checkbox submits nothing at all, so absence is "off".
    isActive: form.get("isActive") === "on" || form.get("isActive") === "true",
  });
}

export async function createAnchorVariantAction(form: FormData): Promise<SeoActionResult> {
  const parsed = readVariant(form);
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  const pathProblem = targetPathProblem(input.targetPath);
  if (pathProblem) return { ok: false, error: pathProblem };

  // Stored as typed, with whitespace collapsed: "IB  tutors" and "IB tutors"
  // are the same anchor, and keeping both would split one rotation in two.
  const anchorText = normaliseAnchor(input.anchorText);

  try {
    const ctx = await requireCapability("seo.manage");

    const created = await mutateAs(ctx, {
      action: "seo.anchor_variant_create",
      entityType: "AnchorTextVariant",
      after: {
        anchorText,
        targetPath: input.targetPath || null,
        keywordClusterId: input.keywordClusterId || null,
        weight: input.weight,
        isActive: input.isActive,
      },
      run: (tx) =>
        tx.anchorTextVariant.create({
          data: {
            anchorText,
            targetPath: input.targetPath || null,
            keywordClusterId: input.keywordClusterId || null,
            weight: input.weight,
            isActive: input.isActive,
          },
          select: { id: true },
        }),
    });

    revalidatePath(ANCHORS);
    revalidatePath(CLUSTERS);
    return {
      ok: true,
      message: input.isActive
        ? `"${anchorText}" added to the rotation. Id ${created.id}.`
        : `"${anchorText}" saved, inactive — it is not in the rotation until you turn it on.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

export async function updateAnchorVariantAction(form: FormData): Promise<SeoActionResult> {
  const parsed = readVariant(form);
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;
  if (!input.id) return { ok: false, error: "Which variant?" };

  const pathProblem = targetPathProblem(input.targetPath);
  if (pathProblem) return { ok: false, error: pathProblem };
  const anchorText = normaliseAnchor(input.anchorText);

  try {
    const ctx = await requireCapability("seo.manage");

    const before = await prisma.anchorTextVariant.findUnique({
      where: { id: input.id },
      select: { anchorText: true, targetPath: true, keywordClusterId: true, weight: true, isActive: true },
    });
    if (!before) return { ok: false, error: "That variant is gone — somebody deleted it while this form was open." };

    await mutateAs(ctx, {
      action: "seo.anchor_variant_update",
      entityType: "AnchorTextVariant",
      entityId: input.id,
      before,
      after: {
        anchorText,
        targetPath: input.targetPath || null,
        keywordClusterId: input.keywordClusterId || null,
        weight: input.weight,
        isActive: input.isActive,
      },
      run: (tx) =>
        tx.anchorTextVariant.update({
          where: { id: input.id },
          data: {
            anchorText,
            targetPath: input.targetPath || null,
            keywordClusterId: input.keywordClusterId || null,
            weight: input.weight,
            isActive: input.isActive,
          },
          select: { id: true },
        }),
    });

    revalidatePath(ANCHORS);
    revalidatePath(CLUSTERS);
    return { ok: true, message: `"${anchorText}" saved.` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Turn one variant on or off.
 *
 * The guard is in the `where`, not around it: `{ id, isActive: !next }` is a
 * compare-and-swap, so two operators clicking the same toggle produce one
 * change and the second is told it was already done. A `findUnique` then an
 * `if` would let both through — Postgres defaults to READ COMMITTED, so
 * neither transaction sees the other's uncommitted row — and the audit trail
 * would carry two rows for one transition.
 */
export async function toggleAnchorVariantAction(form: FormData): Promise<SeoActionResult> {
  const parsed = toggleSchema.safeParse({
    id: form.get("id") ?? "",
    next: form.get("next") === "true",
  });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const { id, next } = parsed.data;

  try {
    const ctx = await requireCapability("seo.manage");

    const changed = await mutateAs(ctx, {
      action: next ? "seo.anchor_variant_activate" : "seo.anchor_variant_deactivate",
      entityType: "AnchorTextVariant",
      entityId: id,
      before: { isActive: !next },
      after: { isActive: next },
      run: (tx) =>
        tx.anchorTextVariant.updateMany({
          where: { id, isActive: !next },
          data: { isActive: next },
        }),
    });

    revalidatePath(ANCHORS);
    if (changed.count === 0) {
      return { ok: false, error: next ? "That variant is already active." : "That variant is already off." };
    }
    return {
      ok: true,
      message: next
        ? "Variant activated — it now takes a share of its destination's links."
        : "Variant deactivated. The remaining active variants absorb its share.",
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Delete a variant.
 *
 * Reason-gated through `requireConfirmed` even though `seo.manage` is not in
 * `REASON_REQUIRED`: it is the one irreversible act here, and it silently
 * reweights every other variant aimed at the same destination. Deactivating is
 * the reversible option and the form says so.
 */
export async function deleteAnchorVariantAction(form: FormData): Promise<SeoActionResult> {
  const parsed = deleteSchema.safeParse({ id: form.get("id") ?? "", reason: form.get("reason") ?? "" });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const { id, reason } = parsed.data;

  try {
    const ctx = await requireConfirmed("seo.manage", reason);

    const before = await prisma.anchorTextVariant.findUnique({
      where: { id },
      select: { anchorText: true, targetPath: true, keywordClusterId: true, weight: true, isActive: true },
    });
    if (!before) return { ok: false, error: "That variant is already gone." };

    // `deleteMany`: the id is the compare-and-swap, so a double submit deletes
    // nothing and says so rather than throwing P2025 at the operator.
    const removed = await mutateAs(ctx, {
      action: "seo.anchor_variant_delete",
      entityType: "AnchorTextVariant",
      entityId: id,
      reason,
      before,
      after: null,
      run: (tx) => tx.anchorTextVariant.deleteMany({ where: { id } }),
    });

    revalidatePath(ANCHORS);
    revalidatePath(CLUSTERS);
    if (removed.count === 0) return { ok: false, error: "That variant is already gone." };
    return { ok: true, message: `"${before.anchorText}" deleted.` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
