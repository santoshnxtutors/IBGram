import { AdminShell } from "../_components/AdminShell";
import { AdminPageHeader, AdminCard, AdminEmptyState } from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";
import { BlogClient } from "./BlogClient";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

export default async function AdminBlogPage() {
  // content.edit, matching /admin/api/blog: ungated, any signed-in viewer who
  // types the URL reads every unpublished draft and gets the editor for it.
  // Not content.publish, which would stop an operator drafting a post at all.
  await requireCapability("content.edit");
  let items: Awaited<ReturnType<typeof prisma.blogPost.findMany>> = [];
  let dbError: string | null = null;
  try {
    items = await prisma.blogPost.findMany({
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
      // Drafts (null publishedAt) sort first; 200 hid every post past the 200th from the only way into the editor.
      take: 1000,
    });
  } catch (err) {
    dbError = err instanceof Error ? err.message : String(err);
  }

  const serialised = items.map((item) => ({
    id: item.id,
    slug: item.slug,
    country: item.country,
    city: item.city,
    title: item.title,
    excerpt: item.excerpt,
    body: item.body,
    authorName: item.authorName,
    status: item.status,
    indexFlag: item.indexFlag,
    publishedAt: item.publishedAt?.toISOString() ?? null,
    tags: item.tags,
    metaTitle: item.metaTitle,
    metaDescription: item.metaDescription,
    metaKeywords: item.metaKeywords,
    readingTimeMinutes: item.readingTimeMinutes,
    featuredImageId: item.featuredImageId,
    ogImageAssetId: item.ogImageAssetId,
    updatedAt: item.updatedAt.toISOString(),
  }));

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Content"
        title="Blog"
        description="Create and edit blog posts. Draft and review posts are not indexed. Set publishedAt to schedule visibility."
      />
      <AdminCard>{dbError ? <AdminEmptyState title="Database not reachable" detail={dbError} /> : <BlogClient items={serialised} />}</AdminCard>
    </AdminShell>
  );
}
