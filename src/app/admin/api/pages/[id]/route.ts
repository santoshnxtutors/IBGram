import type { NextRequest } from "next/server";

import { getAffectedPathsForPage } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { getPageById, updatePage } from "../../../_lib/admin-data";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs } from "../../../_lib/audit";
import { adminPageEditorSchema } from "../../../_validators/admin-validators";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("content.edit");
  if (isResponse(ctx)) return ctx;
  const { id } = await context.params;
  const page = await getPageById(decodeURIComponent(id));
  if (!page) return jsonNoStore({ error: "Page not found." }, { status: 404 });
  return jsonNoStore({ page });
}

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("content.publish");
  if (isResponse(ctx)) return ctx;
  const { id } = await context.params;
  const body = await request.json();
  const parsed = adminPageEditorSchema.safeParse(body);
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid page payload.", issues: parsed.error.flatten().fieldErrors }, { status: 400 });
  }
  const before = await getPageById(decodeURIComponent(id));
  // ponytail: updatePage uses the global client, so only the audit row is
  // transactional here. Thread a tx through admin-data if that matters.
  const saved = await mutateAs(ctx, {
    action: "page.publish",
    entityType: "GeneratedPage",
    entityId: decodeURIComponent(id),
    before,
    run: () => updatePage(decodeURIComponent(id), body),
  });
  if (!saved) return jsonNoStore({ error: "Page not found." }, { status: 404 });
  const revalidated = applyRevalidationTargets(getAffectedPathsForPage(before, saved.page));
  return jsonNoStore({ ...saved, revalidated });
}
