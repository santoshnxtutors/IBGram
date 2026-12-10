import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/cache/revalidation";

import { getPages } from "../../_lib/admin-data";
import { requireAdminRequest } from "../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../_lib/access";
import { saveGeneratedPageAudited } from "../../_lib/generated-page-save";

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
    // This is the generator's save (edits are PATCH on [id]). The batch queue's
    // "Save as draft" goes through the same helper.
    const result = await saveGeneratedPageAudited(ctx, body.page);
    if (!result.ok) return jsonNoStore({ error: result.error }, { status: 409 });
    const { page: saved, dbResult, revalidated } = result;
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
