import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs, requireReason } from "../../../_lib/audit";
import { SEO_CACHE_TAGS } from "@/lib/seo/seo-db";

export const dynamic = "force-dynamic";

const sitemapEntrySchema = z.object({
  loc: z.string().url(),
  lastmod: z.string().datetime().optional().nullable(),
  changefreq: z.enum(["always", "hourly", "daily", "weekly", "monthly", "yearly", "never"]).optional().nullable(),
  priority: z.number().min(0).max(1).optional().nullable(),
  isIncluded: z.boolean().optional(),
});

const sitemapUpdateSchema = sitemapEntrySchema.partial().extend({ id: z.string().min(1) });

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("seo.manage");
  if (isResponse(ctx)) return ctx;
  const rows = await prisma.sitemapEntry.findMany({ orderBy: { loc: "asc" } });
  return jsonNoStore({ entries: rows });
}

export async function POST(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("seo.manage");
  if (isResponse(ctx)) return ctx;
  const parsed = sitemapEntrySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  }
  const row = await mutateAs(ctx, {
    action: "sitemapEntry.upsert",
    entityType: "SitemapEntry",
    metadata: { loc: parsed.data.loc },
    run: (tx) =>
      tx.sitemapEntry.upsert({
        where: { loc: parsed.data.loc },
        create: {
          loc: parsed.data.loc,
          lastmod: parsed.data.lastmod ? new Date(parsed.data.lastmod) : null,
          changefreq: parsed.data.changefreq ?? null,
          priority: parsed.data.priority ?? null,
          isIncluded: parsed.data.isIncluded ?? true,
        },
        update: {
          lastmod: parsed.data.lastmod ? new Date(parsed.data.lastmod) : undefined,
          changefreq: parsed.data.changefreq ?? undefined,
          priority: parsed.data.priority ?? undefined,
          isIncluded: parsed.data.isIncluded ?? undefined,
        },
      }),
  });
  applyRevalidationTargets({ tags: [SEO_CACHE_TAGS.sitemap], paths: ["/sitemap.xml"], reason: "sitemap rules changed" });
  return jsonNoStore({ entry: row });
}

export async function PATCH(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("seo.manage");
  if (isResponse(ctx)) return ctx;
  const parsed = sitemapUpdateSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  }
  const { id, lastmod, ...rest } = parsed.data;
  const row = await mutateAs(ctx, {
    action: "sitemapEntry.update",
    entityType: "SitemapEntry",
    entityId: id,
    run: (tx) =>
      tx.sitemapEntry.update({
        where: { id },
        data: {
          ...rest,
          ...(lastmod !== undefined ? { lastmod: lastmod ? new Date(lastmod) : null } : {}),
        },
      }),
  });
  applyRevalidationTargets({ tags: [SEO_CACHE_TAGS.sitemap], paths: ["/sitemap.xml"], reason: "sitemap rules changed" });
  return jsonNoStore({ entry: row });
}

export async function DELETE(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("seo.manage");
  if (isResponse(ctx)) return ctx;
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return jsonNoStore({ error: "id required" }, { status: 400 });
  const reason = await requireReason(request);
  if (isResponse(reason)) return reason;
  await mutateAs(ctx, {
    action: "sitemapEntry.delete",
    entityType: "SitemapEntry",
    entityId: id,
    reason,
    destructive: true,
    run: (tx) => tx.sitemapEntry.delete({ where: { id } }),
  });
  applyRevalidationTargets({ tags: [SEO_CACHE_TAGS.sitemap], paths: ["/sitemap.xml"], reason: "sitemap rules changed" });
  return jsonNoStore({ ok: true });
}
