import type { NextRequest } from "next/server";
import { deleteUserAccount } from "@/lib/account/delete-account";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { mutateAs } from "../../../_lib/audit";

export const dynamic = "force-dynamic";

/** Admin permanently deletes a student or tutor account (and a tutor's public profile). */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  // `access.manage` is reason-gated, and the reason travels in the body.
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const reason = typeof body.reason === "string" ? body.reason : undefined;

  const ctx = await requireCapabilityForApi("access.manage", { reason });
  if (isResponse(ctx)) return ctx;

  const { id } = await params;
  const result = await deleteUserAccount(id, { deletedBy: "admin" });
  if (!result.ok) return jsonNoStore({ error: result.error }, { status: result.status });

  // `deleteUserAccount` opens its own transaction, so the audit row is written
  // after it rather than inside it — nesting would take a second connection
  // from a pool that defaults to one.
  await mutateAs(ctx, {
    action: "account.delete",
    entityType: "User",
    entityId: id,
    reason,
    run: async () => result,
  });

  return jsonNoStore({ ok: true });
}
