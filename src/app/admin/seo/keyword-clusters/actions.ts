"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { prisma } from "@/lib/db";

import { AccessDeniedError, isMissingTableError, requireCapability, requireConfirmed } from "../../_lib/access";
import { AuditRequiredError, mutateAs } from "../../_lib/audit";
import {
  MAX_KEYWORDS_PER_CLUSTER,
  isClusterIntent,
  parseKeywordList,
  slugifyCluster,
  type SeoActionResult,
} from "./shared";

/**
 * Writing keyword clusters.
 *
 * `"use server"` means this file may export async functions and NOTHING else —
 * no schema, no constant, no type. The zod schema below is a module local for
 * that reason; `page-exports.test.ts` catches the mistake in a second, and the
 * build catches it twenty minutes in while naming only the route.
 *
 * The pure rules (what a keyword list is, what a slug is, which intents exist)
 * live in `./shared.ts` so the form, these actions and the tests read one
 * source rather than three that drift.
 */

const CLUSTERS = "/admin/seo/keyword-clusters";
const ANCHORS = "/admin/seo/anchor-text";

/**
 * Every rule carries its own message.
 *
 * The bundled zod renders "Invalid input" for any rule without one, which
 * tells an operator which form they are on and nothing else.
 */
const clusterSchema = z.object({
  id: z.string({ message: "Which cluster?" }).trim(),
  name: z
    .string({ message: "Give the cluster a name." })
    .trim()
    .min(2, "Give the cluster a name of at least 2 characters.")
    .max(120, "Keep the name under 120 characters."),
  slug: z.string({ message: "A slug must be text." }).trim().max(80, "Keep the slug under 80 characters."),
  primaryKeyword: z
    .string({ message: "Name the keyword this cluster is built around." })
    .trim()
    .min(2, "The primary keyword needs at least 2 characters.")
    .max(160, "Keep the primary keyword under 160 characters."),
  keywords: z.string({ message: "Secondary keywords must be text." }).max(8000, "That is too many keywords to paste at once — keep it under 8000 characters."),
  intent: z
    .string({ message: "Intent must be text." })
    .trim()
    .refine((value) => value === "" || isClusterIntent(value), "Pick one of the listed intents, or leave it unset."),
  notes: z.string({ message: "Notes must be text." }).trim().max(2000, "Keep notes under 2000 characters."),
});

const deleteSchema = z.object({
  id: z.string({ message: "Which cluster?" }).trim().min(1, "Which cluster?"),
  reason: z
    .string({ message: "A reason is required." })
    .trim()
    .min(8, "Write a reason of at least 8 characters — it goes on the audit row."),
});

function firstProblem(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the form and try again.";
}

/**
 * Next signals control flow by throwing an Error carrying a `digest`, and
 * `requireCapability` calls `notFound()`. Read here so a capability refusal
 * becomes a sentence under the form instead of `NEXT_HTTP_ERROR_FALLBACK;404`;
 * any other digest is a `redirect()` and has to keep travelling.
 */
function describe(caught: unknown): string {
  const digest =
    typeof caught === "object" && caught !== null && typeof (caught as { digest?: unknown }).digest === "string"
      ? (caught as { digest: string }).digest
      : null;
  if (digest) {
    if (!digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")) throw caught;
    return "You do not have access to change keyword clusters.";
  }
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to change keyword clusters.";
  }
  if (isMissingTableError(caught)) {
    return "Keyword clusters are not available on this environment yet — the migration has not run.";
  }
  // Matched by CODE, never by message text. `slug` is the only unique index on
  // the table, so P2002 can mean exactly one thing here.
  if ((caught as { code?: unknown } | null)?.code === "P2002") {
    return "A cluster with that slug already exists. Give this one a different name, or edit the existing cluster.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function readCluster(form: FormData) {
  return clusterSchema.safeParse({
    id: form.get("id") ?? "",
    name: form.get("name") ?? "",
    slug: form.get("slug") ?? "",
    primaryKeyword: form.get("primaryKeyword") ?? "",
    keywords: form.get("keywords") ?? "",
    intent: form.get("intent") ?? "",
    notes: form.get("notes") ?? "",
  });
}

export async function createKeywordClusterAction(form: FormData): Promise<SeoActionResult> {
  const parsed = readCluster(form);
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;

  const slug = slugifyCluster(input.slug || input.name);
  if (!slug) {
    return {
      ok: false,
      error: "That name has no letters or digits in it, so it produces no slug. Give the cluster a name somebody could search for.",
    };
  }

  const keywords = parseKeywordList(input.keywords);

  try {
    const ctx = await requireCapability("seo.manage");

    /**
     * A plain `create`, and the idempotency guard is the DATABASE's: `slug` is
     * unique, so two concurrent submits of the same cluster produce one row
     * and the loser gets P2002. A find-then-create `if` would let both through
     * — Postgres defaults to READ COMMITTED, so neither transaction sees the
     * other's uncommitted row.
     */
    const created = await mutateAs(ctx, {
      action: "seo.keyword_cluster_create",
      entityType: "KeywordCluster",
      after: { name: input.name, slug, primaryKeyword: input.primaryKeyword, keywords, intent: input.intent || null },
      metadata: { keywordCount: keywords.length },
      run: (tx) =>
        tx.keywordCluster.create({
          data: {
            name: input.name,
            slug,
            primaryKeyword: input.primaryKeyword,
            keywords,
            intent: input.intent || null,
            notes: input.notes || null,
          },
          select: { id: true },
        }),
    });

    revalidatePath(CLUSTERS);
    revalidatePath(ANCHORS);
    return {
      ok: true,
      message: `Cluster "${input.name}" created with ${keywords.length} secondary keyword${keywords.length === 1 ? "" : "s"}. Id ${created.id}.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

export async function updateKeywordClusterAction(form: FormData): Promise<SeoActionResult> {
  const parsed = readCluster(form);
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const input = parsed.data;
  if (!input.id) return { ok: false, error: "Which cluster?" };

  const slug = slugifyCluster(input.slug || input.name);
  if (!slug) {
    return {
      ok: false,
      error: "That name has no letters or digits in it, so it produces no slug. Give the cluster a name somebody could search for.",
    };
  }
  const keywords = parseKeywordList(input.keywords);

  try {
    const ctx = await requireCapability("seo.manage");

    const before = await prisma.keywordCluster.findUnique({
      where: { id: input.id },
      select: { name: true, slug: true, primaryKeyword: true, keywords: true, intent: true, notes: true },
    });
    if (!before) return { ok: false, error: "That cluster is gone — somebody deleted it while this form was open." };

    await mutateAs(ctx, {
      action: "seo.keyword_cluster_update",
      entityType: "KeywordCluster",
      entityId: input.id,
      before,
      after: {
        name: input.name,
        slug,
        primaryKeyword: input.primaryKeyword,
        keywords,
        intent: input.intent || null,
        notes: input.notes || null,
      },
      run: (tx) =>
        tx.keywordCluster.update({
          where: { id: input.id },
          data: {
            name: input.name,
            slug,
            primaryKeyword: input.primaryKeyword,
            keywords,
            intent: input.intent || null,
            notes: input.notes || null,
          },
          select: { id: true },
        }),
    });

    revalidatePath(CLUSTERS);
    revalidatePath(ANCHORS);
    return { ok: true, message: `Cluster "${input.name}" saved. ${keywords.length} secondary keyword${keywords.length === 1 ? "" : "s"} (cap ${MAX_KEYWORDS_PER_CLUSTER}).` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Delete a cluster.
 *
 * Reason-gated through `requireConfirmed` even though `seo.manage` is not in
 * `REASON_REQUIRED`: this is the only irreversible act on the surface, and it
 * silently detaches every anchor-text variant underneath it (the relation is
 * `onDelete: SetNull`, so the variants survive as orphans rather than
 * vanishing). "Who untethered forty anchors from their cluster, and why" is a
 * question somebody asks later.
 */
export async function deleteKeywordClusterAction(form: FormData): Promise<SeoActionResult> {
  const parsed = deleteSchema.safeParse({ id: form.get("id") ?? "", reason: form.get("reason") ?? "" });
  if (!parsed.success) return { ok: false, error: firstProblem(parsed.error) };
  const { id, reason } = parsed.data;

  try {
    const ctx = await requireConfirmed("seo.manage", reason);

    const before = await prisma.keywordCluster.findUnique({
      where: { id },
      select: { name: true, slug: true, primaryKeyword: true, _count: { select: { anchorVariants: true } } },
    });
    if (!before) return { ok: false, error: "That cluster is already gone." };

    const removed = await mutateAs(ctx, {
      action: "seo.keyword_cluster_delete",
      entityType: "KeywordCluster",
      entityId: id,
      reason,
      before,
      after: null,
      metadata: { detachedAnchorVariants: before._count.anchorVariants },
      /**
       * `deleteMany`, not `delete`: the id is the compare-and-swap, so a
       * second submit of the same form deletes nothing and reports it, rather
       * than throwing P2025 at an operator who double-clicked.
       */
      run: (tx) => tx.keywordCluster.deleteMany({ where: { id } }),
    });

    revalidatePath(CLUSTERS);
    revalidatePath(ANCHORS);
    if (removed.count === 0) return { ok: false, error: "That cluster is already gone." };
    return {
      ok: true,
      message:
        before._count.anchorVariants > 0
          ? `Cluster "${before.name}" deleted. ${before._count.anchorVariants} anchor variant${before._count.anchorVariants === 1 ? " is" : "s are"} now unassigned and still live — reassign or deactivate them on Anchor text.`
          : `Cluster "${before.name}" deleted.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
