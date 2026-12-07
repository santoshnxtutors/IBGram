"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { isRetentionKey, retentionCutoff } from "@/lib/admin/retention";

import { AccessDeniedError, requireConfirmed } from "../../_lib/access";
import { mutateAs } from "../../_lib/audit";
import { purgeRetention } from "../../_lib/retention";
import type { ReasonActionResult } from "../../_ui/ReasonActionButton";

const purgeSchema = z.object({
  key: z.string({ message: "Pick a category." }).refine(isRetentionKey, { message: "That is not a retention category." }),
  reason: z
    .string({ message: "Write a reason." })
    .trim()
    .min(8, { message: "Write a reason of at least 8 characters." })
    .max(500, { message: "Keep the reason under 500 characters." }),
});

/** Owner only. Deletes ONE category past its retention period, audited with counts. */
export async function purgeRetentionAction(form: FormData): Promise<ReasonActionResult> {
  const parsed = purgeSchema.safeParse({ key: form.get("key") ?? "", reason: form.get("reason") ?? "" });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  const key = parsed.data.key;
  if (!isRetentionKey(key)) return { ok: false, error: "That is not a retention category." };

  try {
    const ctx = await requireConfirmed("platform.view", parsed.data.reason);
    if (ctx.level !== "owner") return { ok: false, error: "Only an owner can delete data under the retention policy." };

    const cutoff = retentionCutoff(key, new Date());
    const deleted = await mutateAs(ctx, {
      action: "retention.purge",
      entityType: "Retention",
      entityId: key,
      reason: parsed.data.reason,
      metadata: { category: key, cutoff: cutoff.toISOString() },
      // A large table can take a while; the default 5s would abort it half-way (it rolls back whole).
      transaction: { timeout: 60_000, maxWait: 10_000 },
      run: async (tx) => ({ deleted: await purgeRetention(tx, key, cutoff) }),
    });
    revalidatePath("/admin/system/retention");
    return { ok: true, message: `Deleted ${deleted.deleted} row(s) older than ${cutoff.toISOString().slice(0, 10)}.` };
  } catch (error) {
    if (error instanceof AccessDeniedError) return { ok: false, error: "Only an owner, with a reason, can do this." };
    return { ok: false, error: error instanceof Error ? error.message : "Could not delete." };
  }
}
