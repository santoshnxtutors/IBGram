import type { NextRequest } from "next/server";

import { jsonNoStore } from "@/lib/cache/revalidation";
import { requireAdminRequest } from "../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../_lib/access";
import { generateAdminSeoDraft } from "../../_lib/admin-data";
import { existingOpeningVerdict } from "../../_lib/generator-queue";
import { adminGeneratorSchema } from "../../_validators/admin-validators";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;
  const ctx = await requireCapabilityForApi("content.edit");
  if (isResponse(ctx)) return ctx;

  const parsed = adminGeneratorSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return jsonNoStore({ error: "Invalid generator input.", issues: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const input = parsed.data;
  const result = await generateAdminSeoDraft({
    pageType: input.pageType,
    cityName: input.cityName,
    localityName: input.localityName || input.area || input.sector || input.society || input.school,
    primaryKeyword: input.primaryKeyword,
    serviceFocus: input.serviceFocus,
    nearbyAreas: [...input.nearbyAreas, ...input.nearbySectors, ...input.nearbySocieties],
    nearbySchools: input.nearbySchools,
    proofNotes: input.proofNotes,
    tutorAvailabilityNotes: input.tutorAvailabilityNotes,
    ctaFocus: input.ctaFocus,
    indexPreference: input.indexPreference,
  });

  // The queue's similarity gate, applied to the one-off draft too: before
  // this, the wizard was the way round it. A single draft has no run to
  // compare against, so this is the queue's second check — the opening
  // against every existing page's. Held back means "rewrite before saving";
  // the wizard reads `similarity.blocked` and will not save the draft.
  const similarity = await existingOpeningVerdict(result.page);
  if (similarity.blocked) {
    result.page.quality.warnings.unshift(
      `Held back by the similarity gate: the opening is ${Math.round(similarity.score * 100)}% the same as ${similarity.against}. Rewrite the H1, hero subtitle and intro before saving.`,
    );
  }

  return jsonNoStore({ ...result, similarity });
}
