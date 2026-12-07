import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { getAffectedPathsForBlog } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi, refusePublishWithoutRights } from "../../../_lib/access";
import { mutateAs } from "../../../_lib/audit";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  slug: z.string().min(1).max(200).optional(),
  title: z.string().min(1).max(300).optional(),
  excerpt: z.string().max(2000).optional().nullable(),
  body: z.string().min(1).optional(),
  authorName: z.string().max(200).optional().nullable(),
  categoryId: z.string().optional().nullable(),
  featuredImageId: z.string().optional().nullable(),
  ogImageAssetId: z.string().optional().nullable(),
  metaTitle: z.string().max(300).optional().nullable(),
  metaDescription: z.string().max(600).optional().nullable(),
  metaKeywords: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  /** URL country segment: "uae" -> /blog/uae/<slug>/. Empty means the flat /blog/<slug>/. */
  country: z
    .string()
    .regex(/^[a-z0-9-]*$/, "Country must be lowercase letters, numbers and hyphens only")
    .max(40, "Country must be 40 characters or fewer")
    .optional()
    .nullable()
    .transform((v) => (v?.trim() ? v.trim().toLowerCase() : null)),
  /** Optional city inside that country, for city-level blog taxonomy. */
  city: z
    .string()
    .regex(/^[a-z0-9-]*$/, "City must be lowercase letters, numbers and hyphens only")
    .max(60, "City must be 60 characters or fewer")
    .optional()
    .nullable()
    .transform((v) => (v?.trim() ? v.trim().toLowerCase() : null)),
  status: z.enum(["draft", "review", "published", "archived"]).optional(),
  indexFlag: z.enum(["index", "noindex", "auto"]).optional(),
  readingTimeMinutes: z.number().int().min(1).max(120).optional().nullable(),
  publishedAt: z.string().datetime().optional().nullable(),
});

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("content.edit");
  if (isResponse(ctx)) return ctx;
  const { id } = await params;
  const parsed = patchSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const publishDenied = refusePublishWithoutRights(ctx, parsed.data.status);
  if (publishDenied) return publishDenied;
  const { publishedAt, ...rest } = parsed.data;
  const existing = await prisma.blogPost.findUnique({ where: { id }, select: { slug: true, status: true } });
  const updated = await mutateAs(ctx, {
    action: "blog.update",
    entityType: "BlogPost",
    entityId: id,
    before: existing,
    run: (tx) =>
      tx.blogPost.update({
        where: { id },
        data: { ...rest, ...(publishedAt !== undefined ? { publishedAt: publishedAt ? new Date(publishedAt) : null } : {}) },
      }),
  });
  const revalidated = applyRevalidationTargets(getAffectedPathsForBlog(existing, updated));
  return jsonNoStore({ item: updated, revalidated });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("content.edit");
  if (isResponse(ctx)) return ctx;
  const { id } = await params;
  const existing = await prisma.blogPost.findUnique({ where: { id }, select: { slug: true, status: true } });
  await mutateAs(ctx, {
    action: "blog.delete",
    entityType: "BlogPost",
    entityId: id,
    before: existing,
    run: (tx) => tx.blogPost.delete({ where: { id } }),
  });
  const revalidated = applyRevalidationTargets(getAffectedPathsForBlog(existing));
  return jsonNoStore({ ok: true, revalidated });
}
