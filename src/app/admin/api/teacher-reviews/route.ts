import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../_lib/access";
import { mutateAs } from "../../_lib/audit";
import { refuseOutOfScope } from "../../_lib/record-scope";

import { scopeWhere, withScope } from "../../_lib/scope";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  tutorId: z.string().min(1),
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

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("reviews.moderate");
  if (isResponse(ctx)) return ctx;
  const items = await prisma.tutorReview.findMany({
    where: withScope({}, scopeWhere(ctx, "reviews")),
    orderBy: [{ createdAt: "desc" }],
    take: 500,
    include: { tutor: { select: { id: true, slug: true, displayName: true } } },
  });
  return jsonNoStore({ items });
}

export async function POST(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("reviews.moderate");
  if (isResponse(ctx)) return ctx;
  const parsed = createSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });

  const { tutorId: rawTutorId, ...rest } = parsed.data;
  const hidden = await refuseOutOfScope(ctx, "tutor", rawTutorId);
  if (hidden) return hidden;
  const tutor = await prisma.tutor.findFirst({
    where: { OR: [{ id: rawTutorId }, { slug: rawTutorId }] },
    select: { id: true },
  });
  if (!tutor) return jsonNoStore({ error: "Tutor not found" }, { status: 404 });

  const created = await mutateAs(ctx, {
    action: "tutorReview.create",
    entityType: "TutorReview",
    metadata: { tutorId: tutor.id, authorName: rest.authorName, status: rest.status },
    run: (tx) => tx.tutorReview.create({ data: { ...rest, tutorId: tutor.id } }),
  });
  applyRevalidationTargets({ tags: [`cms:tutor-reviews:${tutor.id}`], paths: [], reason: "review added" }, { expireNow: true });
  return jsonNoStore({ item: created });
}
