import type { NextRequest } from "next/server";
import { z } from "zod";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs } from "../../../_lib/audit";
import { refuseOutOfScope } from "../../../_lib/record-scope";

export const dynamic = "force-dynamic";

// Same list as the dropdown on /admin/demo-bookings.
const patchSchema = z.object({ status: z.enum(["new", "contacted", "scheduled", "completed", "cancelled"]) });

/** Move a demo request through the admin pipeline. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("leads.manage");
  if (isResponse(ctx)) return ctx;

  const parsed = patchSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: "Invalid status." }, { status: 400 });

  const { id } = await params;
  const hidden = await refuseOutOfScope(ctx, "demoRequest", id);
  if (hidden) return hidden;
  const updated = await mutateAs(ctx, {
    action: "demo.update",
    entityType: "DemoRequest",
    entityId: id,
    metadata: { status: parsed.data.status },
    run: (tx) => tx.demoRequest.updateMany({ where: { id }, data: { status: parsed.data.status } }),
  });
  if (updated.count === 0) return jsonNoStore({ error: "Demo request not found." }, { status: 404 });
  return jsonNoStore({ ok: true });
}
