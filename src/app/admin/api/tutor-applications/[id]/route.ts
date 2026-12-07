import type { NextRequest } from "next/server";
import { z } from "zod";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs } from "../../../_lib/audit";

export const dynamic = "force-dynamic";

const patchSchema = z.object({ action: z.enum(["approve", "reject"]) });

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("tutors.verify");
  if (isResponse(ctx)) return ctx;

  const { id } = await params;
  const parsed = patchSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: "Invalid action" }, { status: 400 });

  const data =
    parsed.data.action === "approve"
      ? { approved: true, status: "active" as const }
      : { approved: false, status: "archived" as const };

  const tutor = await mutateAs(ctx, {
    action: parsed.data.action === "approve" ? "tutor.verify" : "tutor.reject",
    entityType: "Tutor",
    entityId: id,
    run: (tx) => tx.tutor.update({ where: { id }, data }),
  });
  return jsonNoStore({ tutor: { id: tutor.id, approved: tutor.approved, status: tutor.status } });
}
