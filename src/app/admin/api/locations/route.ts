import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { getLocations } from "../../_lib/admin-data";
import { requireAdminRequest } from "../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../_lib/access";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("content.edit");
  if (isResponse(ctx)) return ctx;
  return jsonNoStore({ locations: await getLocations() });
}
