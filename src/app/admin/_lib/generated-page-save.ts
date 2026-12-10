import "server-only";

import { getAffectedPathsForPage } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets } from "@/lib/cache/revalidation";
import { writeGeneratedPageToDb } from "@/lib/cms/generated-page-writer";
import { saveGeneratedPage } from "@/lib/generated-pages/store";
import type { GeneratedSeoPage } from "@/lib/page-generator/types";
import { validateGeneratedSeoPage } from "@/lib/page-generator/validators";

import type { StaffContext } from "./access";
import { mutateAs, type MutateInput } from "./audit";
import { existingOpeningVerdict } from "./generator-queue";

type Tx = Parameters<MutateInput<unknown>["run"]>[0];

/**
 * The generator's save: one path for the wizard (`POST /admin/api/pages`) and
 * for a batch run's "Save as draft" (generator-jobs), so both obey the same
 * validation, the same gate and the same write.
 *
 * The similarity verdict is decided again here, not taken on trust. The page's
 * database rows and the audit row share one transaction; the JSON file is
 * written only once that transaction has committed, so a failed write, audit
 * row or commit leaves it untouched as well.
 *
 * Throws when the page is invalid or the write fails. Returns `ok: false` only
 * for the similarity hold, which is a verdict, not an error.
 *
 * `inTx` runs inside the transaction after the database write — the queue
 * records the saved page on its log row there, so the two commit together.
 */
export async function saveGeneratedPageAudited(
  ctx: StaffContext,
  raw: unknown,
  options: {
    action?: string;
    metadata?: Record<string, unknown>;
    inTx?: (tx: Tx, dbId: string | undefined) => Promise<unknown>;
  } = {},
): Promise<
  | { ok: true; page: GeneratedSeoPage; dbResult: { ok: boolean; id?: string; error?: string }; revalidated: ReturnType<typeof applyRevalidationTargets> }
  | { ok: false; error: string }
> {
  const page = validateGeneratedSeoPage(raw);
  const similarity = await existingOpeningVerdict(page);
  if (similarity.blocked) {
    return {
      ok: false,
      error: `Held back by the similarity gate: the opening is ${Math.round(similarity.score * 100)}% the same as ${similarity.against}. Rewrite the H1, hero subtitle and intro before saving.`,
    };
  }

  const { dbResult } = await mutateAs(ctx, {
    action: options.action ?? "page.publish",
    entityType: "GeneratedPage",
    entityId: page.pageId,
    metadata: { canonicalUrl: page.canonicalUrl, status: page.status, indexFlag: page.indexFlag, ...options.metadata },
    run: async (tx) => {
      const written = await writeGeneratedPageToDb(page, tx);
      await options.inTx?.(tx, written.id);
      // The audit row's after-state: the page as it will be saved, and its row.
      return { saved: page, dbResult: written };
    },
  });
  // After the commit, never inside it: a file write cannot be rolled back.
  const saved = saveGeneratedPage(page);

  const revalidated = applyRevalidationTargets(
    getAffectedPathsForPage({
      canonicalUrl: saved.canonicalUrl,
      pageType: saved.pageType,
      status: saved.status,
      indexFlag: saved.indexFlag,
      slug: saved.slug,
    }),
  );

  return { ok: true, page: saved, dbResult, revalidated };
}
