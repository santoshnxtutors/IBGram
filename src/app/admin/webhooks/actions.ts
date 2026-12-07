"use server";

/**
 * Server action for the webhook inbox. One verb: replay.
 *
 * Returns `{ ok }` or `{ error }` rather than throwing, so the refusal an
 * operator needs — "this delivery failed signature verification" — reaches the
 * browser as that sentence rather than as a production error digest.
 */
import { revalidatePath } from "next/cache";

import { AccessDeniedError } from "../_lib/access";
import { IntegrationsError, replayDelivery } from "../_lib/integrations-admin";

export type ReplayResult = { ok: true; message: string } | { ok: false; error: string };

export async function replayDeliveryAction(form: FormData): Promise<ReplayResult> {
  try {
    const result = await replayDelivery({
      id: String(form.get("id") ?? ""),
      reason: String(form.get("reason") ?? ""),
    });
    revalidatePath("/admin/webhooks");
    return { ok: true, message: result.message };
  } catch (caught) {
    if (caught instanceof IntegrationsError) return { ok: false, error: caught.message };
    if (caught instanceof AccessDeniedError) {
      return {
        ok: false,
        error:
          caught.reason === "no-reason"
            ? "Write a reason of at least 8 characters before replaying a delivery."
            : "You do not have access to do that.",
      };
    }
    throw caught;
  }
}
