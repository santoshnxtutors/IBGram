import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { getAffectedPathsForBlog } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi, refusePublishWithoutRights } from "../../../_lib/access";
import { mutateAs, requireReason } from "../../../_lib/audit";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  slug: z
    .string({ message: "The slug must be text." })
    .min(1, { message: "Enter a slug." })
    .max(200, { message: "Keep the slug under 200 characters." })
    .optional(),
  title: z
    .string({ message: "The title must be text." })
    .min(1, { message: "Enter a title." })
    .max(300, { message: "Keep the title under 300 characters." })
    .optional(),
  excerpt: z.string({ message: "The excerpt must be text." }).max(2000, { message: "Keep the excerpt under 2,000 characters." }).optional().nullable(),
  body: z.string({ message: "The body must be text." }).min(1, { message: "The post needs a body." }).optional(),
  authorName: z.string({ message: "The author must be text." }).max(200, { message: "Keep the author under 200 characters." }).optional().nullable(),
  categoryId: z.string({ message: "Pick a category." }).optional().nullable(),
  featuredImageId: z.string({ message: "Pick a featured image." }).optional().nullable(),
  ogImageAssetId: z.string({ message: "Pick a social image." }).optional().nullable(),
  metaTitle: z.string({ message: "The meta title must be text." }).max(300, { message: "Keep the meta title under 300 characters." }).optional().nullable(),
  metaDescription: z
    .string({ message: "The meta description must be text." })
    .max(600, { message: "Keep the meta description under 600 characters." })
    .optional()
    .nullable(),
  metaKeywords: z.array(z.string({ message: "Each keyword must be text." }), { message: "Keywords must be a list." }).optional(),
  tags: z.array(z.string({ message: "Each tag must be text." }), { message: "Tags must be a list." }).optional(),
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
  status: z.enum(["draft", "review", "published", "archived"], { message: "Pick draft, review, published or archived." }).optional(),
  indexFlag: z.enum(["index", "noindex", "auto"], { message: "Pick index, noindex or auto." }).optional(),
  readingTimeMinutes: z
    .number({ message: "Reading time must be a number of minutes." })
    .int({ message: "Reading time must be whole minutes." })
    .min(1, { message: "Reading time is at least 1 minute." })
    .max(120, { message: "Reading time is at most 120 minutes." })
    .optional()
    .nullable(),
  publishedAt: z.string({ message: "The publish date must be text." }).datetime({ message: "Enter a valid publish date." }).optional().nullable(),
});

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("content.edit");
  if (isResponse(ctx)) return ctx;
  const { id } = await params;
  const parsed = patchSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const { publishedAt, ...rest } = parsed.data;
  const existing = await prisma.blogPost.findUnique({ where: { id }, select: { slug: true, status: true, country: true } });
  if (!existing) return jsonNoStore({ error: "Post not found." }, { status: 404 });
  const publishDenied = refusePublishWithoutRights(ctx, parsed.data.status, existing.status);
  if (publishDenied) return publishDenied;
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
  const reason = await requireReason(request);
  if (isResponse(reason)) return reason;
  const { id } = await params;
  const existing = await prisma.blogPost.findUnique({ where: { id }, select: { slug: true, status: true, country: true } });
  if (!existing) return jsonNoStore({ error: "Post not found." }, { status: 404 });
  // Taking a live post down is a change to the public site.
  const liveDenied = refusePublishWithoutRights(ctx, null, existing.status);
  if (liveDenied) return liveDenied;
  await mutateAs(ctx, {
    action: "blog.delete",
    entityType: "BlogPost",
    entityId: id,
    reason,
    destructive: true,
    before: existing,
    run: (tx) => tx.blogPost.delete({ where: { id } }),
  });
  const revalidated = applyRevalidationTargets(getAffectedPathsForBlog(existing));
  return jsonNoStore({ ok: true, revalidated });
}
