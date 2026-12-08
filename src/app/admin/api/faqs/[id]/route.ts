import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { getAffectedPathsForFaq } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi, refusePublishWithoutRights } from "../../../_lib/access";
import { mutateAs, requireReason } from "../../../_lib/audit";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  question: z.string().min(1).max(500).optional(),
  answer: z.string().min(1).max(4000).optional(),
  category: z.string().max(120).optional().nullable(),
  citySlug: z.string().max(120).optional().nullable(),
  pageId: z.string().optional().nullable(),
  curriculum: z.enum(["IB", "IGCSE", "BOTH"]).optional().nullable(),
  sortOrder: z.number().int().optional(),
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
  const before = await prisma.faqItem.findUnique({ where: { id } });
  if (!before) return jsonNoStore({ error: "FAQ not found." }, { status: 404 });
  const publishDenied = refusePublishWithoutRights(ctx, parsed.data.status, before.status);
  if (publishDenied) return publishDenied;
  const updated = await mutateAs(ctx, {
    action: "faq.update",
    entityType: "FaqItem",
    entityId: id,
    before,
    run: (tx) => tx.faqItem.update({ where: { id }, data: parsed.data }),
  });
  const revalidated = applyRevalidationTargets(getAffectedPathsForFaq(before, updated));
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
  const before = await prisma.faqItem.findUnique({ where: { id } });
  if (!before) return jsonNoStore({ error: "FAQ not found." }, { status: 404 });
  const liveDenied = refusePublishWithoutRights(ctx, null, before.status);
  if (liveDenied) return liveDenied;
  await mutateAs(ctx, {
    action: "faq.delete",
    entityType: "FaqItem",
    entityId: id,
    reason,
    destructive: true,
    before,
    run: (tx) => tx.faqItem.delete({ where: { id } }),
  });
  const revalidated = applyRevalidationTargets(getAffectedPathsForFaq(before));
  return jsonNoStore({ ok: true, revalidated });
}
