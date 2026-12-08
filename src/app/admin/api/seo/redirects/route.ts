import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs, requireReason } from "../../../_lib/audit";
import { SEO_CACHE_TAGS } from "@/lib/seo/seo-db";

export const dynamic = "force-dynamic";

const redirectCreateSchema = z.object({
  sourcePath: z.string().min(1).max(2048),
  targetPath: z.string().min(1).max(2048),
  statusCode: z.number().int().min(300).max(308).optional(),
  reason: z.string().max(500).optional(),
  isActive: z.boolean().optional(),
});

const redirectUpdateSchema = redirectCreateSchema.partial().extend({ id: z.string().min(1) });

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("seo.manage");
  if (isResponse(ctx)) return ctx;
  const rows = await prisma.redirectRule.findMany({ orderBy: { updatedAt: "desc" } });
  return jsonNoStore({ redirects: rows });
}

export async function POST(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("seo.manage");
  if (isResponse(ctx)) return ctx;
  const parsed = redirectCreateSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  }
  const row = await mutateAs(ctx, {
    action: "redirectRule.upsert",
    entityType: "RedirectRule",
    metadata: { sourcePath: parsed.data.sourcePath, targetPath: parsed.data.targetPath },
    run: (tx) =>
      tx.redirectRule.upsert({
        where: { sourcePath: parsed.data.sourcePath },
        create: {
          sourcePath: parsed.data.sourcePath,
          targetPath: parsed.data.targetPath,
          statusCode: parsed.data.statusCode ?? 301,
          reason: parsed.data.reason,
          isActive: parsed.data.isActive ?? true,
        },
        update: {
          targetPath: parsed.data.targetPath,
          statusCode: parsed.data.statusCode ?? 301,
          reason: parsed.data.reason,
          isActive: parsed.data.isActive ?? true,
        },
      }),
  });
  applyRevalidationTargets({ tags: [SEO_CACHE_TAGS.redirects], paths: [], reason: "redirect rules changed" });
  return jsonNoStore({ redirect: row });
}

export async function PATCH(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("seo.manage");
  if (isResponse(ctx)) return ctx;
  const parsed = redirectUpdateSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  }
  const { id, ...data } = parsed.data;
  const row = await mutateAs(ctx, {
    action: "redirectRule.update",
    entityType: "RedirectRule",
    entityId: id,
    run: (tx) => tx.redirectRule.update({ where: { id }, data }),
  });
  applyRevalidationTargets({ tags: [SEO_CACHE_TAGS.redirects], paths: [], reason: "redirect rules changed" });
  return jsonNoStore({ redirect: row });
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
    action: "redirectRule.delete",
    entityType: "RedirectRule",
    entityId: id,
    reason,
    destructive: true,
    run: (tx) => tx.redirectRule.delete({ where: { id } }),
  });
  applyRevalidationTargets({ tags: [SEO_CACHE_TAGS.redirects], paths: [], reason: "redirect rules changed" });
  return jsonNoStore({ ok: true });
}
