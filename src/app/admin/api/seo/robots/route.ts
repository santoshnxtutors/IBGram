import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs, requireReason } from "../../../_lib/audit";
import { SEO_CACHE_TAGS } from "@/lib/seo/seo-db";

export const dynamic = "force-dynamic";

const robotsCreateSchema = z.object({
  userAgent: z.string().min(1).max(120).optional(),
  directive: z.enum(["Allow", "Disallow", "Crawl-delay"]),
  path: z.string().min(1).max(2048),
  isActive: z.boolean().optional(),
});

const robotsUpdateSchema = robotsCreateSchema.partial().extend({ id: z.string().min(1) });

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("seo.manage");
  if (isResponse(ctx)) return ctx;
  const rows = await prisma.robotsRule.findMany({ orderBy: [{ userAgent: "asc" }, { directive: "asc" }] });
  return jsonNoStore({ rules: rows });
}

export async function POST(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("seo.manage");
  if (isResponse(ctx)) return ctx;
  const parsed = robotsCreateSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  }
  const row = await mutateAs(ctx, {
    action: "robotsRule.create",
    entityType: "RobotsRule",
    metadata: { directive: parsed.data.directive, path: parsed.data.path },
    run: (tx) =>
      tx.robotsRule.create({
        data: {
          userAgent: parsed.data.userAgent ?? "*",
          directive: parsed.data.directive,
          path: parsed.data.path,
          isActive: parsed.data.isActive ?? true,
        },
      }),
  });
  applyRevalidationTargets({ tags: [SEO_CACHE_TAGS.robots], paths: ["/robots.txt"], reason: "robots rules changed" });
  return jsonNoStore({ rule: row });
}

export async function PATCH(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("seo.manage");
  if (isResponse(ctx)) return ctx;
  const parsed = robotsUpdateSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
  }
  const { id, ...data } = parsed.data;
  const row = await mutateAs(ctx, {
    action: "robotsRule.update",
    entityType: "RobotsRule",
    entityId: id,
    run: (tx) => tx.robotsRule.update({ where: { id }, data }),
  });
  applyRevalidationTargets({ tags: [SEO_CACHE_TAGS.robots], paths: ["/robots.txt"], reason: "robots rules changed" });
  return jsonNoStore({ rule: row });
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
    action: "robotsRule.delete",
    entityType: "RobotsRule",
    entityId: id,
    reason,
    destructive: true,
    run: (tx) => tx.robotsRule.delete({ where: { id } }),
  });
  applyRevalidationTargets({ tags: [SEO_CACHE_TAGS.robots], paths: ["/robots.txt"], reason: "robots rules changed" });
  return jsonNoStore({ ok: true });
}
