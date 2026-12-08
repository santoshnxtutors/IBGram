import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../../_lib/access";
import { mutateAs } from "../../../../_lib/audit";
import { refuseOutOfScope } from "../../../../_lib/record-scope";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  authorName: z.string().min(1).max(200),
  authorRole: z.string().max(120).optional().nullable(),
  location: z.string().max(120).optional().nullable(),
  rating: z.number().int().min(1).max(5).optional(),
  quote: z.string().min(1).max(2000),
  curriculum: z.enum(["IB", "IGCSE", "BOTH"]).optional().nullable(),
  imageAssetId: z.string().optional().nullable(),
  status: z.enum(["draft", "review", "published", "archived"]).optional(),
  featured: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

async function resolveTutorId(idOrSlug: string): Promise<string | null> {
  const found = await prisma.tutor.findFirst({
    where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }] },
    select: { id: true },
  });
  return found?.id ?? null;
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("people.view");
  if (isResponse(ctx)) return ctx;

  const { id } = await params;
  const hidden = await refuseOutOfScope(ctx, "tutor", id);
  if (hidden) return hidden;
  const tutorId = await resolveTutorId(id);
  if (!tutorId) return jsonNoStore({ error: "Tutor not found" }, { status: 404 });
  const items = await prisma.tutorReview.findMany({
    where: { tutorId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
    take: 200,
  });
  return jsonNoStore({ items });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("reviews.moderate");
  if (isResponse(ctx)) return ctx;

  const { id } = await params;
  const hidden = await refuseOutOfScope(ctx, "tutor", id);
  if (hidden) return hidden;
  const tutorId = await resolveTutorId(id);
  if (!tutorId) return jsonNoStore({ error: "Tutor not found" }, { status: 404 });
  const parsed = createSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const created = await mutateAs(ctx, {
    action: "review.create",
    entityType: "TutorReview",
    metadata: { tutorId },
    run: (tx) => tx.tutorReview.create({ data: { ...parsed.data, tutorId } }),
  });
  applyRevalidationTargets(
    { tags: [`cms:tutor-reviews:${tutorId}`], paths: [`/tutor-profile/${tutorId}/`], reason: "review added" },
    { expireNow: true },
  );
  return jsonNoStore({ item: created });
}
