import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { handleAdminLogout } from "../../../_lib/admin-auth";

export const dynamic = "force-dynamic";

/**
 * No live session required: a browser signed out for inactivity still has to
 * be able to clear its cookies and revoke the Session row. handleAdminLogout
 * checks the signature itself before it revokes anything, and the cookies are
 * SameSite=Strict, so another site cannot send them here. It could still
 * clear them with a cross-site form post, so a browser that says the request
 * came from another site is refused (old browsers send no such header).
 */
export async function POST(request: NextRequest) {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") {
    return jsonNoStore({ error: "Not from the admin console." }, { status: 403 });
  }
  return handleAdminLogout(request);
}
