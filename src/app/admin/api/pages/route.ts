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
    // ponytail: saveGeneratedPage/writeGeneratedPageToDb use the global client, so
    // only the audit row is transactional here. Pass a tx through them if that matters.
    const { saved, dbResult } = await mutateAs(ctx, {
      action: "page.publish",
      entityType: "GeneratedPage",
      entityId: page.pageId,
      metadata: { canonicalUrl: page.canonicalUrl, status: page.status, indexFlag: page.indexFlag },
      run: async () => {
        const savedPage = saveGeneratedPage(page);
        return { saved: savedPage, dbResult: await writeGeneratedPageToDb(savedPage) };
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
