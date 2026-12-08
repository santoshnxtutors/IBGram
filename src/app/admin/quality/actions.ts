"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { tableReady } from "@/lib/admin/schema-ready";
import { RECOMPUTE_BEFORE_KEY, sweepQualityScores } from "@/lib/quality/sweep";

import { AccessDeniedError, requireConfirmed } from "../_lib/access";
import { mutateAs } from "../_lib/audit";
import type { ReasonActionResult } from "../_ui/ReasonActionButton";

const recomputeSchema = z.object({
  reason: z
    .string({ message: "Write a reason." })
    .trim()
    .min(8, { message: "Write a reason of at least 8 characters." })
    .max(500, { message: "Keep the reason under 500 characters." }),
});

/** Recomputed before the action returns, so the board visibly moves; the sweep does the rest. */
const FIRST_BATCH = 25;

/** `notFound()` and friends must keep propagating, or a deny-by-404 becomes an error message. */
function isNextControlFlow(error: unknown): boolean {
  const digest = (error as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && digest.startsWith("NEXT_");
}

/**
 * "Recompute all": every stored score computed before now becomes due.
 *
 * Not a loop over every tutor inside one request — that is the 3am page. It
 * moves the watermark the sweep reads (`quality.recompute_before`, audited
 * with the reason), recomputes a first batch at once under the person who
 * pressed it, and leaves the rest to the 5-minute sweep.
 */
export async function recomputeAllQualityAction(form: FormData): Promise<ReasonActionResult> {
  const parsed = recomputeSchema.safeParse({ reason: form.get("reason") ?? "" });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  const { reason } = parsed.data;

  try {
    const ctx = await requireConfirmed("tutors.edit", reason);
    if (!(await tableReady("TutorQuality")) || !(await tableReady("SiteSetting"))) {
      return { ok: false, error: "The quality table is not migrated on this database yet, so there is nowhere to store a score. Nothing was changed." };
    }

    const at = new Date();
    const value = { at: at.toISOString(), byStaffId: ctx.staffId };
    await mutateAs(ctx, {
      action: "tutor.quality.recompute_all",
      entityType: "SiteSetting",
      entityId: RECOMPUTE_BEFORE_KEY,
      reason,
      after: { recomputeBefore: value.at },
      run: (tx) =>
        tx.siteSetting.upsert({
          where: { key: RECOMPUTE_BEFORE_KEY },
          update: { value },
          // Operational state: never part of a public settings payload.
          create: { key: RECOMPUTE_BEFORE_KEY, value, isPublic: false },
          select: { id: true },
        }),
    });

    // The watermark is committed from here on, so a failure below is reported
    // as "the sweep will do it", never as "nothing was changed".
    revalidatePath("/admin/quality");
    let first;
    try {
      first = await sweepQualityScores(at, { take: FIRST_BATCH, as: ctx });
    } catch (error) {
      console.error("[quality] first recompute batch failed", error);
      return { ok: true, message: "Every score is now due. The first batch could not run just now; the sweep recomputes them over the next few hours." };
    }

    if (first.skipped) return { ok: false, error: `Every score is marked due, but none could be stored: ${first.skipped}` };
    const failed = first.failed.length > 0 ? ` ${first.failed.length} could not be computed and will be retried later.` : "";
    return {
      ok: true,
      message: `Every score is now due. ${first.processed} recomputed just now; the sweep recomputes the rest within the next few hours.${failed}`,
    };
  } catch (error) {
    if (isNextControlFlow(error)) throw error;
    if (error instanceof AccessDeniedError) return { ok: false, error: "You need tutor-editing rights and a reason to recompute every score." };
    console.error("[quality] recompute all failed", error);
    return { ok: false, error: "The recompute did not start. Nothing was changed." };
  }
}
