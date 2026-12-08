import type { NextRequest } from "next/server";
import { z } from "zod";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs } from "../../../_lib/audit";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  status: z
    .enum(["received", "reviewing", "shortlisted", "rejected", "hired", "withdrawn"], {
      message: "Pick a status from the list.",
    })
    .optional(),
  adminNotes: z
    .string({ message: "Notes must be text." })
    .max(4000, "Keep notes under 4,000 characters.")
    .optional()
    .nullable(),
});

const deleteSchema = z.object({
  reason: z
    .string({ message: "Write a reason for deleting this application." })
    .trim()
    .min(8, "Write a reason of at least 8 characters.")
    .max(500, "Keep the reason under 500 characters."),
});

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("leads.manage");
  if (isResponse(ctx)) return ctx;

  const { id } = await params;
  const parsed = patchSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Check the form and try again." }, { status: 400 });

  const item = await mutateAs(ctx, {
    action: "jobApplication.update",
    entityType: "JobApplication",
    entityId: id,
    metadata: { fields: Object.keys(parsed.data) },
    run: (tx) =>
      tx.jobApplication.update({
        where: { id },
        data: parsed.data,
        // What changed, and nothing else: the row also carries the applicant's
        // contact details, which leads.manage alone does not entitle anyone to.
        select: { id: true, status: true, adminNotes: true },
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
  const parsed = deleteSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "A reason is required." }, { status: 422 });

  await mutateAs(ctx, {
    action: "jobApplication.delete",
    entityType: "JobApplication",
    entityId: id,
    reason: parsed.data.reason,
    destructive: true,
    // The deleted row is what lands on the audit row: the only copy left.
    run: (tx) => tx.jobApplication.delete({ where: { id } }),
  });
  return jsonNoStore({ ok: true });
}
