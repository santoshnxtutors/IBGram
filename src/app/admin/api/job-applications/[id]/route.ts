import type { NextRequest } from "next/server";
import { z } from "zod";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs } from "../../../_lib/audit";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  status: z.enum(["received", "reviewing", "shortlisted", "rejected", "hired", "withdrawn"]).optional(),
  adminNotes: z.string().max(4000).optional().nullable(),
});

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("leads.manage");
  if (isResponse(ctx)) return ctx;

  const { id } = await params;
  const parsed = patchSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });

  const item = await mutateAs(ctx, {
    action: "jobApplication.update",
    entityType: "JobApplication",
    entityId: id,
    metadata: { fields: Object.keys(parsed.data) },
    run: (tx) =>
      tx.jobApplication.update({
        where: { id },
        data: parsed.data,
      }),
  });
  return jsonNoStore({ item });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("leads.manage");
  if (isResponse(ctx)) return ctx;

  const { id } = await params;
  await mutateAs(ctx, {
    action: "jobApplication.delete",
    entityType: "JobApplication",
    entityId: id,
    run: (tx) => tx.jobApplication.delete({ where: { id } }),
  });
  return jsonNoStore({ ok: true });
}
