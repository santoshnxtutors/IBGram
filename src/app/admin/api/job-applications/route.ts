import type { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../_lib/access";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("leads.view");
  if (isResponse(ctx)) return ctx;

  const items = await prisma.jobApplication.findMany({
    orderBy: [{ createdAt: "desc" }],
    take: 300,
    include: { job: { select: { slug: true, title: true, department: true } } },
  });

  return jsonNoStore({ items });
}
