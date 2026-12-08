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
