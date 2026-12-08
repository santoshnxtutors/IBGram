import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { getAffectedPathsForHomepage } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi, refusePublishWithoutRights } from "../../../_lib/access";
import { mutateAs, requireReason } from "../../../_lib/audit";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  displayName: z.string().min(1).max(200).optional(),
  sectionType: z.string().min(1).max(120).optional(),
  heading: z.string().max(500).optional().nullable(),
  subheading: z.string().max(1000).optional().nullable(),
  body: z.string().max(8000).optional().nullable(),
  sortOrder: z.number().int().optional(),
  isVisible: z.boolean().optional(),
  status: z.enum(["draft", "review", "published", "archived"]).optional(),
});

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("content.edit");
  if (isResponse(ctx)) return ctx;
  const { id } = await params;
  const parsed = patchSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const before = await prisma.homepageSection.findUnique({ where: { id } });
  if (!before) return jsonNoStore({ error: "Section not found." }, { status: 404 });
  const publishDenied = refusePublishWithoutRights(ctx, parsed.data.status, before.status);
  if (publishDenied) return publishDenied;
  const updated = await mutateAs(ctx, {
    action: "homepageSection.update",
    entityType: "HomepageSection",
    entityId: id,
    before,
    run: (tx) => tx.homepageSection.update({ where: { id }, data: parsed.data }),
  });
  const revalidated = applyRevalidationTargets(getAffectedPathsForHomepage());
  return jsonNoStore({ item: updated, revalidated });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("content.edit");
  if (isResponse(ctx)) return ctx;
  const reason = await requireReason(request);
  if (isResponse(reason)) return reason;
  const { id } = await params;
  const before = await prisma.homepageSection.findUnique({ where: { id } });
  if (!before) return jsonNoStore({ error: "Section not found." }, { status: 404 });
  const liveDenied = refusePublishWithoutRights(ctx, null, before.status);
  if (liveDenied) return liveDenied;
  await mutateAs(ctx, {
    action: "homepageSection.delete",
    entityType: "HomepageSection",
    entityId: id,
    reason,
    destructive: true,
    before,
    run: (tx) => tx.homepageSection.delete({ where: { id } }),
  });
  const revalidated = applyRevalidationTargets(getAffectedPathsForHomepage());
  return jsonNoStore({ ok: true, revalidated });
}
