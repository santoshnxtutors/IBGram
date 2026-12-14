import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { getAffectedPathsForBlog } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi, refusePublishWithoutRights } from "../../_lib/access";
import { mutateAs } from "../../_lib/audit";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  slug: z.string().min(1).max(200),
  title: z.string().min(1).max(300),
  excerpt: z.string().max(2000).optional().nullable(),
  body: z.string().min(1),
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

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("content.edit");
  if (isResponse(ctx)) return ctx;
  const items = await prisma.blogPost.findMany({
    orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
    // Drafts (null publishedAt) sort first; 200 hid every post past the 200th from the only way into the editor.
    take: 1000,
    include: { category: true },
  });
  return jsonNoStore({ items });
}

export async function POST(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("content.edit");
  if (isResponse(ctx)) return ctx;
  const parsed = createSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  const publishDenied = refusePublishWithoutRights(ctx, parsed.data.status);
  if (publishDenied) return publishDenied;
  const { publishedAt, ...data } = parsed.data;
  const created = await mutateAs(ctx, {
    action: "blog.create",
    entityType: "BlogPost",
    metadata: { slug: data.slug },
    run: (tx) =>
      tx.blogPost.create({
        data: { ...data, ...(publishedAt ? { publishedAt: new Date(publishedAt) } : {}) },
      }),
  });
  const revalidated = applyRevalidationTargets(getAffectedPathsForBlog(created));
  return jsonNoStore({ item: created, revalidated });
}
