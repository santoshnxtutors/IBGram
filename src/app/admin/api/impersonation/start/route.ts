import { NextResponse } from "next/server";

import { requireConfirmed } from "../../../_lib/access";
import { AccessDeniedError } from "../../../_lib/access";
import { ImpersonationError, startImpersonation } from "../../../_lib/impersonation";

/** Begins a "view as" session. Needs `impersonate` plus a written reason. */
export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const targetUserId = typeof body?.targetUserId === "string" ? body.targetUserId : "";
  const reason = typeof body?.reason === "string" ? body.reason : "";
  const canWrite = body?.canWrite === true;

  try {
    await requireConfirmed("impersonate", reason);
    const ticket = await startImpersonation({ targetUserId, reason, canWrite });
    return NextResponse.json(
      { ok: true, targetLabel: ticket.targetLabel, canWrite: ticket.canWrite, expiresAt: ticket.expiresAt },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      return NextResponse.json({ error: "A written reason is required." }, { status: 422 });
    }
    if (error instanceof ImpersonationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}
