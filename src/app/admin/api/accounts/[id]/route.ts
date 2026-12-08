import type { NextRequest } from "next/server";
import { deleteUserAccount } from "@/lib/account/delete-account";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { writeAuditRow } from "../../../_lib/audit";
import { refuseOutOfScope } from "../../../_lib/record-scope";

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
  const hidden = await refuseOutOfScope(ctx, "account", id);
  if (hidden) return hidden;
  // The attributed audit row is written inside deleteUserAccount's own
  // transaction (it cleans up photos after commit, so it owns the
  // transaction): the delete and the row that explains it land together or
  // not at all. Only the account's kind is kept — no personal details.
  const result = await deleteUserAccount(
    id,
    { deletedBy: "admin" },
    {
      writeAudit: (tx, facts) =>
        writeAuditRow(tx, ctx, {
          action: "account.delete",
          entityType: "User",
          entityId: id,
          reason,
          destructive: true,
          before: facts,
          after: null,
        }),
    },
  );
  if (!result.ok) return jsonNoStore({ error: result.error }, { status: result.status });

  return jsonNoStore({ ok: true });
}
