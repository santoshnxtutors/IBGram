import type { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { getAffectedPathsForTutor } from "@/lib/cache/affected-paths";
import { applyRevalidationTargets, jsonNoStore } from "@/lib/cache/revalidation";
import { planPrimaryFlip } from "@/lib/tutors/admin-tutor-location-fields";
import { requireAdminRequest } from "../../../../_lib/admin-auth";
import { isResponse, requireCapabilityForApi } from "../../../../_lib/access";
import { mutateAs } from "../../../../_lib/audit";
import { refuseOutOfScope } from "../../../../_lib/record-scope";

export const dynamic = "force-dynamic";

/**
 * Which of a tutor's locations IS their city.
 *
 * The complaint this answers is "by default city is Gurgaon and from admin it
 * is not changing". Two separate causes: nothing ever set `isPrimary`, so the
 * city shown was `locations[0]` out of a set where every row has
 * `priority: 0` — a tie Postgres breaks however it likes — and the editor only
 * ever offered ONE city field, which rewrote every row rather than choosing
 * between them.
 *
 * The flip has to be two writes in one transaction: clear the old flag, then
 * set the new one. A partial unique index (`isPrimary` where true) rejects the
 * pair in the other order, and a half-applied flip leaves a tutor with two
 * cities or none.
 */

const schema = z.object({
  locationId: z.string({ message: "Pick a location." }).trim().min(1, "Pick a location."),
});

/**
 * True for "this table or column does not exist", and nothing else. Matched on
 * the code, never the message. `isPrimary` is a new column, so a console
 * deployed ahead of its database must say so rather than 500.
 */
function isMissingSchema(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2021" || error.code === "P2022") return true;
  }
  const code = (error as { code?: unknown } | null)?.code;
  return code === "42P01" || code === "42703";
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = requireAdminRequest(request);
  if (session instanceof Response) return session;

  const ctx = await requireCapabilityForApi("tutors.edit");
  if (isResponse(ctx)) return ctx;

  const { id } = await params;
  const hidden = await refuseOutOfScope(ctx, "tutor", id);
  if (hidden) return hidden;
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return jsonNoStore({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  const { locationId } = parsed.data;

  try {
    const tutor = await prisma.tutor.findFirst({
      where: { OR: [{ id }, { slug: id }] },
      select: { id: true, slug: true },
    });
    if (!tutor) return jsonNoStore({ error: `No tutor found for "${id}".` }, { status: 404 });

    const rows = await prisma.tutorLocation.findMany({
      where: { tutorId: tutor.id },
      select: { id: true, isPrimary: true, cityName: true, citySlug: true, areaName: true, sectorName: true, societyName: true },
    });

    const plan = planPrimaryFlip(rows, locationId);
    if (!plan) {
      return jsonNoStore({ error: "That location does not belong to this tutor." }, { status: 404 });
    }

    const chosen = rows.find((row) => row.id === plan.set)!;

    await mutateAs(ctx, {
      action: "tutor.primary-location",
      entityType: "Tutor",
      entityId: tutor.id,
      metadata: { locationId: plan.set, city: chosen.cityName, cleared: plan.clear.length },
      run: async (tx) => {
        // Clear first, always. The index that keeps exactly one primary row
        // rejects the other order.
        if (plan.clear.length > 0) {
          await tx.tutorLocation.updateMany({ where: { id: { in: plan.clear } }, data: { isPrimary: false } });
        }
        await tx.tutorLocation.update({ where: { id: plan.set }, data: { isPrimary: true } });
        return { id: plan.set };
      },
    });

    const revalidated = applyRevalidationTargets(
      getAffectedPathsForTutor({ id: tutor.id, slug: tutor.slug, primaryCitySlug: chosen.citySlug }),
    );

    return jsonNoStore({
      ok: true,
      locationId: plan.set,
      city: chosen.cityName,
      place: [chosen.societyName, chosen.sectorName, chosen.areaName, chosen.cityName].filter(Boolean).join(", "),
      revalidated,
    });
  } catch (error) {
    if (isMissingSchema(error)) {
      return jsonNoStore(
        { error: "This database does not have the primary-city column yet, so the choice cannot be saved. Run the migration first." },
        { status: 503 },
      );
    }
    const message = error instanceof Error ? error.message : String(error);
    return jsonNoStore({ error: `Could not change the primary city: ${message.slice(0, 300)}` }, { status: 500 });
  }
}
