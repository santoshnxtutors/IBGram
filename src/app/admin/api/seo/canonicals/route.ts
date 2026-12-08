import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs, requireReason } from "../../../_lib/audit";
import { SEO_CACHE_TAGS } from "@/lib/seo/seo-db";

export const dynamic = "force-dynamic";

const canonicalCreateSchema = z.object({
  sourcePath: z.string().min(1).max(2048),
  targetPath: z.string().min(1).max(2048),
  reason: z.string().max(500).optional(),
  isActive: z.boolean().optional(),
});

const canonicalUpdateSchema = canonicalCreateSchema.partial().extend({ id: z.string().min(1) });

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("seo.manage");
  if (isResponse(ctx)) return ctx;
  const rows = await prisma.canonicalRule.findMany({ orderBy: { updatedAt: "desc" } });
  return jsonNoStore({ canonicals: rows });
}

export async function POST(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("seo.manage");
  if (isResponse(ctx)) return ctx;
  const parsed = canonicalCreateSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  }
  const row = await mutateAs(ctx, {
    action: "canonicalRule.upsert",
    entityType: "CanonicalRule",
    metadata: { sourcePath: parsed.data.sourcePath, targetPath: parsed.data.targetPath },
    run: (tx) =>
      tx.canonicalRule.upsert({
        where: { sourcePath: parsed.data.sourcePath },
        create: {
          sourcePath: parsed.data.sourcePath,
          targetPath: parsed.data.targetPath,
          reason: parsed.data.reason,
          isActive: parsed.data.isActive ?? true,
        },
        update: {
          targetPath: parsed.data.targetPath,
          reason: parsed.data.reason,
          isActive: parsed.data.isActive ?? true,
        },
      }),
  });
  applyRevalidationTargets({ tags: [SEO_CACHE_TAGS.canonicals], paths: [], reason: "canonical rules changed" });
  return jsonNoStore({ canonical: row });
}

export async function PATCH(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("seo.manage");
  if (isResponse(ctx)) return ctx;
  const parsed = canonicalUpdateSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  }
  const { id, ...data } = parsed.data;
  const row = await mutateAs(ctx, {
    action: "canonicalRule.update",
    entityType: "CanonicalRule",
    entityId: id,
    run: (tx) => tx.canonicalRule.update({ where: { id }, data }),
  });
  applyRevalidationTargets({ tags: [SEO_CACHE_TAGS.canonicals], paths: [], reason: "canonical rules changed" });
  return jsonNoStore({ canonical: row });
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
    action: "canonicalRule.delete",
    entityType: "CanonicalRule",
    entityId: id,
    reason,
    destructive: true,
    run: (tx) => tx.canonicalRule.delete({ where: { id } }),
  });
  applyRevalidationTargets({ tags: [SEO_CACHE_TAGS.canonicals], paths: [], reason: "canonical rules changed" });
  return jsonNoStore({ ok: true });
}
