import type { NextRequest } from "next/server";
import { handleAdminActivity } from "../../../_lib/admin-auth";

export const dynamic = "force-dynamic";

/** The shell's IdleWatch posts here when a person has clicked, typed or scrolled. */
export async function POST(request: NextRequest) {
  return handleAdminActivity(request);
}
