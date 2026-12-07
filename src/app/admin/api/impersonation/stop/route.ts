import { NextResponse } from "next/server";

import { stopImpersonation } from "../../../_lib/impersonation";

/**
 * Ends a "view as" session.
 *
 * Deliberately needs no capability check: stopping is always safe, and a person
 * whose grant was revoked mid-session must still be able to get out.
 */
export async function POST() {
  await stopImpersonation();
  return NextResponse.redirect(
    new URL("/admin/people", process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000"),
    { status: 303 },
  );
}
