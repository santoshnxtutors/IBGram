import { NextResponse } from "next/server";
import { z } from "zod";

import { AccessDeniedError, requireConfirmed } from "../../../_lib/access";
import { ImpersonationError, startImpersonation } from "../../../_lib/impersonation";
import { dashboardPathFor, ticketCookie, ticketCookiePaths } from "../../../_lib/impersonation-ticket";

const bodySchema = z.object({
  targetUserId: z
    .string({ message: "Say whose dashboard to open." })
    .trim()
    .min(1, "Say whose dashboard to open.")
    .max(64, "That account id is not valid."),
  reason: z
    .string({ message: "A written reason is required." })
    .trim()
    .min(8, "Write a reason of at least 8 characters.")
    .max(500, "Keep the reason under 500 characters."),
  canWrite: z.boolean({ message: "canWrite must be true or false." }).optional(),
  returnTo: z.string({ message: "returnTo must be a path." }).max(200, "returnTo is too long.").optional(),
});

const NO_STORE = { "cache-control": "no-store" };

/**
 * Begins a "view as" session. Needs `impersonate` plus a written reason, and
 * `impersonate.write` as well for a session that may make changes.
 *
 * The ticket is set on /admin (banner, Stop) and on the one dashboard it opens,
 * never on "/" — see `ticketCookiePaths`.
 */
export async function POST(request: Request) {
  const raw: unknown = await request.json().catch(() => ({}));
  const typedReason = (raw as { reason?: unknown } | null)?.reason;

  try {
    // Before the body is judged: without `impersonate` this answers 404, so
    // the route is not disclosed by a validation message.
    await requireConfirmed("impersonate", typeof typedReason === "string" ? typedReason : "");

    const parsed = bodySchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Check the request and try again." },
        { status: 422, headers: NO_STORE },
      );
    }
    const { targetUserId, reason, canWrite, returnTo } = parsed.data;

    const { ticket, token } = await startImpersonation({ targetUserId, reason, canWrite, returnTo });
    const response = NextResponse.json(
      {
        ok: true,
        targetLabel: ticket.targetLabel,
        canWrite: ticket.canWrite,
        expiresAt: ticket.expiresAt,
        href: `${dashboardPathFor(ticket.targetKind)}/`,
      },
      { headers: NO_STORE },
    );
    const maxAge = (ticket.expiresAt - ticket.issuedAt) / 1000;
    for (const path of ticketCookiePaths(ticket.targetKind)) {
      response.headers.append("set-cookie", ticketCookie(token, path, maxAge));
    }
    return response;
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      return NextResponse.json({ error: "Write a reason of at least 8 characters." }, { status: 422, headers: NO_STORE });
    }
    if (error instanceof ImpersonationError) {
      return NextResponse.json({ error: error.message }, { status: 400, headers: NO_STORE });
    }
    throw error;
  }
}
