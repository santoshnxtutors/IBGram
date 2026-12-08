import type { NextRequest } from "next/server";
import { z } from "zod";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../../../_lib/access";
import { mutateAs, requireReason } from "../../../../../_lib/audit";
import { refuseOutOfScope } from "../../../../../_lib/record-scope";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  authorName: z.string().min(1).max(200).optional(),
  authorRole: z.string().max(120).optional().nullable(),
  location: z.string().max(120).optional().nullable(),
  rating: z.number().int().min(1).max(5).optional(),
  quote: z.string().min(1).max(2000).optional(),
  curriculum: z.enum(["IB", "IGCSE", "BOTH"]).optional().nullable(),
  imageAssetId: z.string().optional().nullable(),
  status: z.enum(["draft", "review", "published", "archived"]).optional(),
  featured: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string; reviewId: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("reviews.moderate");
  if (isResponse(ctx)) return ctx;

  const { reviewId } = await params;
  const hidden = await refuseOutOfScope(ctx, "tutorReview", reviewId);
  if (hidden) return hidden;
  const parsed = patchSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const updated = await mutateAs(ctx, {
    action: "review.update",
    entityType: "TutorReview",
    entityId: reviewId,
    metadata: { fields: Object.keys(parsed.data) },
    run: (tx) => tx.tutorReview.update({ where: { id: reviewId }, data: parsed.data }),
  });
  applyRevalidationTargets(
    { tags: [`cms:tutor-reviews:${updated.tutorId}`], paths: [`/tutor-profile/${updated.tutorId}/`], reason: "review edited" },
    { expireNow: true },
  );
  return jsonNoStore({ item: updated });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string; reviewId: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("reviews.moderate");
  if (isResponse(ctx)) return ctx;

  const reason = await requireReason(request);
  if (isResponse(reason)) return reason;

  const { reviewId } = await params;
  const hidden = await refuseOutOfScope(ctx, "tutorReview", reviewId);
  if (hidden) return hidden;
  const deleted = await mutateAs(ctx, {
    action: "review.delete",
    entityType: "TutorReview",
    entityId: reviewId,
    reason,
    destructive: true,
    run: (tx) => tx.tutorReview.delete({ where: { id: reviewId } }),
  });
  applyRevalidationTargets(
    { tags: [`cms:tutor-reviews:${deleted.tutorId}`], paths: [`/tutor-profile/${deleted.tutorId}/`], reason: "review deleted" },
    { expireNow: true },
  );
  return jsonNoStore({ ok: true });
}
