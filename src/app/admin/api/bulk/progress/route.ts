import type { NextRequest } from "next/server";
import { z } from "zod";

import { jsonNoStore } from "@/lib/cache/revalidation";
import { prisma } from "@/lib/db";
import { isMissingTableError } from "@/lib/db-errors";
import { isResponse, requireCapabilityForApi } from "../../../_lib/access";
import { requireAdminRequest } from "../../../_lib/admin-auth";

/**
 * How far a bulk run has got, for the bulk bar's progress meter (gap 17).
 *
 * A route handler rather than a server action because Next runs a page's
 * server actions one at a time: a progress poll made as an action would queue
 * behind the very run it is asking about.
 *
 * The run's id is not known until the run returns, so the bar asks first with
 * no `action` (and gets the server's clock back), starts the run, then polls
 * for its own newest operation with that action since that moment. Only the
 * caller's own operations are ever read.
 *
 * ponytail: two runs of the same action by the same person started within the
 * same poll are indistinguishable; the meter shows the newer. A run key on
 * BulkOperation removes that if it ever matters.
 */

export const dynamic = "force-dynamic";

const Query = z.object({
  action: z
    .string({ message: "Say which bulk action this is." })
    .min(1, { message: "Say which bulk action this is." })
    .max(200, { message: "That action name is too long." }),
  since: z.iso.datetime({ message: "`since` must be the ISO time the server gave you." }),
});

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  // The capability every level holds: this only ever reads the caller's own runs.
  const ctx = await requireCapabilityForApi("people.view", { reading: true });
  if (isResponse(ctx)) return ctx;

  const now = new Date().toISOString();
  const params = new URL(request.url).searchParams;
  // The anchor: the server's "now", so the poll never depends on the browser's clock.
  if (!params.has("action")) return jsonNoStore({ now, operation: null });

  const parsed = Query.safeParse({ action: params.get("action"), since: params.get("since") });
  if (!parsed.success) {
    return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "That request could not be read." }, { status: 400 });
  }

  // The cutover owner cannot run bulk actions (no StaffMember row), so has none.
  if (ctx.staffId.startsWith("env:")) return jsonNoStore({ now, operation: null });

  try {
    const operation = await prisma.bulkOperation.findFirst({
      where: { staffId: ctx.staffId, action: parsed.data.action, createdAt: { gte: new Date(parsed.data.since) } },
      orderBy: { createdAt: "desc" },
      select: { id: true, totalRows: true, succeeded: true, failed: true, status: true },
    });
    return jsonNoStore({ now, operation });
  } catch (error) {
    if (isMissingTableError(error)) return jsonNoStore({ now, operation: null });
    throw error;
  }
}
