import type { NextRequest } from "next/server";
import { z } from "zod";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { prisma } from "@/lib/db";
import { storedProfileVerdict } from "@/lib/tutor/publish-gate";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs } from "../../../_lib/audit";
import { refuseOutOfScope } from "../../../_lib/record-scope";

export const dynamic = "force-dynamic";

const patchSchema = z.object({ action: z.enum(["approve", "reject"]) });

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("tutors.verify");
  if (isResponse(ctx)) return ctx;

  const { id } = await params;
  const hidden = await refuseOutOfScope(ctx, "tutor", id);
  if (hidden) return hidden;
  const parsed = patchSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: "Invalid action" }, { status: 400 });

  const data =
    parsed.data.action === "approve"
      ? { approved: true, status: "active" as const }
      : { approved: false, status: "archived" as const };

  // Approving publishes, so it passes the same completeness bar as every other path.
  if (parsed.data.action === "approve") {
    const verdict = await storedProfileVerdict(prisma, id);
    if (!verdict?.canPublish) {
      return jsonNoStore(
        { error: `Not published: ${verdict?.summary ?? "the profile could not be read."}` },
        { status: 422 },
      );
    }
  }

  const tutor = await mutateAs(ctx, {
    action: parsed.data.action === "approve" ? "tutor.verify" : "tutor.reject",
    entityType: "Tutor",
    entityId: id,
    run: (tx) => tx.tutor.update({ where: { id }, data }),
  });
  return jsonNoStore({ tutor: { id: tutor.id, approved: tutor.approved, status: tutor.status } });
}
