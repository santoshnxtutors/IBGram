import { NextResponse } from "next/server";

import { stopImpersonation } from "../../../_lib/impersonation";
import { TICKET_COOKIE_PATHS_ALL, ticketCookie } from "../../../_lib/impersonation-ticket";

/**
 * Ends a "view as" session and returns to the record it was started from.
 *
 * Deliberately needs no capability check: stopping is always safe, and a person
 * whose grant was revoked mid-session must still be able to get out. The ticket
 * is cleared on every path one can sit on, including "/" from before tickets
 * were path-scoped.
 */
export async function POST() {
  const ended = await stopImpersonation();
  const response = NextResponse.redirect(
    new URL(ended?.returnTo ?? "/admin/dashboard/", process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000"),
    { status: 303 },
  );
  for (const path of TICKET_COOKIE_PATHS_ALL) response.headers.append("set-cookie", ticketCookie("", path, 0));
  response.headers.set("cache-control", "no-store");
  return response;
}
