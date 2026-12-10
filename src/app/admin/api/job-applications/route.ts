import type { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../_lib/admin-auth";
import { canSeeContactDetails, isResponse, requireCapabilityForApi } from "../../_lib/access";
import { maskEmail, maskPhone } from "../../_lib/masking";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("leads.view");
  if (isResponse(ctx)) return ctx;

  const [items, showContact] = await Promise.all([
    prisma.jobApplication.findMany({
      orderBy: [{ createdAt: "desc" }],
      take: 300,
      include: { job: { select: { slug: true, title: true, department: true } } },
      // Expected pay is money, the page's rule: not read without money.view,
      // so it is absent from the JSON rather than blanked in it.
      omit: { expectedCompensation: !ctx.capabilities.has("money.view") },
    }),
    canSeeContactDetails(),
  ]);

  // The same rule as the page: owners and leads read contact details; anyone
  // else holding leads.view gets them masked, and reveals one through
  // revealFieldAction (reason, cap, RevealLog).
  return jsonNoStore({
    items: showContact
      ? items
      : items.map((item) => ({
          ...item,
          email: maskEmail(item.email),
          phone: item.phone ? maskPhone(item.phone) : null,
        })),
  });
}
