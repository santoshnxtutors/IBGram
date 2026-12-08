import type { NextRequest } from "next/server";
import { saveGeneratedPage } from "@/lib/generated-pages/store";
import { writeGeneratedPageToDb } from "@/lib/cms/generated-page-writer";
import { validateGeneratedSeoPage } from "@/lib/page-generator/validators";
import { getAffectedPathsForPage } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";

import { getPages } from "../../_lib/admin-data";
import { requireAdminRequest } from "../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../_lib/access";
import { mutateAs } from "../../_lib/audit";
import { existingOpeningVerdict } from "../../_lib/generator-queue";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("content.edit");
  if (isResponse(ctx)) return ctx;
  return jsonNoStore({ pages: await getPages() });
}

export async function POST(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("content.publish");
  if (isResponse(ctx)) return ctx;
  try {
    const body = await request.json();
    const page = validateGeneratedSeoPage(body.page);
    // This is the generator's save (edits are PATCH on [id]), so the similarity
    // verdict the wizard obeys is decided again here, not taken on trust.
    const similarity = await existingOpeningVerdict(page);
    if (similarity.blocked) {
      return jsonNoStore(
        {
          error: `Held back by the similarity gate: the opening is ${Math.round(similarity.score * 100)}% the same as ${similarity.against}. Rewrite the H1, hero subtitle and intro before saving.`,
        },
        { status: 409 },
      );
    }
    // The page's rows and the audit row share one transaction. The JSON file
    // is written last, so a database failure leaves it untouched as well.
    const { saved, dbResult } = await mutateAs(ctx, {
      action: "page.publish",
      entityType: "GeneratedPage",
      entityId: page.pageId,
      metadata: { canonicalUrl: page.canonicalUrl, status: page.status, indexFlag: page.indexFlag },
      run: async (tx) => {
        const written = await writeGeneratedPageToDb(page, tx);
        return { saved: saveGeneratedPage(page), dbResult: written };
      },
    });
    const revalidated = applyRevalidationTargets(
      getAffectedPathsForPage({
        canonicalUrl: saved.canonicalUrl,
        pageType: saved.pageType,
        status: saved.status,
        indexFlag: saved.indexFlag,
        slug: saved.slug,
      }),
    );
    return jsonNoStore({
      page: saved,
      persisted: dbResult.ok,
      revalidated,
      message: dbResult.ok
        ? "Saved generated draft to local generated-pages store and Prisma database."
        : `Saved generated draft locally; database write failed: ${dbResult.error}`,
    });
  } catch (error) {
    return jsonNoStore({ error: error instanceof Error ? error.message : "Page save failed." }, { status: 400 });
  }
}
