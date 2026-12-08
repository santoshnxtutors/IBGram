import type { NextRequest } from "next/server";
import { z } from "zod";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs, requireReason } from "../../../_lib/audit";
import { refuseOutOfScope } from "../../../_lib/record-scope";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  status: z.enum(["new", "reviewing", "contacted", "closed", "spam"]).optional(),
  adminNotes: z.string().max(4000).optional().nullable(),
});

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("leads.manage");
  if (isResponse(ctx)) return ctx;

  const { id } = await params;
  const hidden = await refuseOutOfScope(ctx, "lead", id);
  if (hidden) return hidden;
  const parsed = patchSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });

  const item = await mutateAs(ctx, {
    action: "lead.update",
    entityType: "ContactLead",
    entityId: id,
    metadata: { fields: Object.keys(parsed.data) },
    // Only the fields this route edits come back. The whole row would hand
    // operators below lead the raw email and phone that /admin/leads masks
    // for them (and copy them into the audit row).
    run: (tx) =>
      tx.contactLead.update({
        where: { id },
        data: parsed.data,
        select: { id: true, status: true, adminNotes: true, updatedAt: true },
      }),
  });
  return jsonNoStore({ item });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("leads.manage");
  if (isResponse(ctx)) return ctx;
  const reason = await requireReason(request);
  if (isResponse(reason)) return reason;

  const { id } = await params;
  const hidden = await refuseOutOfScope(ctx, "lead", id);
  if (hidden) return hidden;
  await mutateAs(ctx, {
    action: "lead.delete",
    entityType: "ContactLead",
    entityId: id,
    reason,
    destructive: true,
    // The deleted row is what `run` returns, so the audit row keeps the only copy.
    run: (tx) => tx.contactLead.delete({ where: { id } }),
  });
  return jsonNoStore({ ok: true });
}
