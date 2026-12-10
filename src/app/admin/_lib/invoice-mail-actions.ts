"use server";

import { revalidatePath } from "next/cache";

import { requireCapability } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import {
  InvoiceMailError,
  describePack,
  parseRecipients,
  readMonthlySetting,
  saveMonthlySetting,
  sendInvoicePack,
} from "./invoice-mail";
import type { MoneyActionResult } from "./payment-actions";

/**
 * The payments desk's "Send invoices by email" panel. Both actions need
 * `money.view` AND `data.export`: the mail carries customer details out of the
 * console. The work itself is in `invoice-mail.ts`, which the monthly job
 * shares — and which is not a "use server" file, so none of it is callable
 * from a browser without passing through here.
 */

export type SendInvoicesInput = {
  from?: unknown;
  to?: unknown;
  recipients?: unknown;
  copy?: unknown;
  message?: unknown;
};

async function gate() {
  await requireCapability("money.view");
  return requireCapability("data.export");
}

/** requireCapability denies with notFound(); anything else with a digest is a redirect and must keep travelling. */
function failure(caught: unknown): MoneyActionResult {
  const digest = (caught as { digest?: unknown } | null)?.digest;
  if (typeof digest === "string") {
    if (!digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")) throw caught;
    return { ok: false, error: "You need money and export access to do that." };
  }
  if (caught instanceof InvoiceMailError || caught instanceof AuditRequiredError) return { ok: false, error: caught.message };
  console.error("[invoice-mail] unhandled failure", caught);
  return { ok: false, error: "That did not go through. The failure is in the server log." };
}

export async function sendInvoicesAction(input: SendInvoicesInput): Promise<MoneyActionResult> {
  try {
    const ctx = await gate();
    const copy = input?.copy === "owner" ? "owner" : "user";
    const pack = await sendInvoicePack({
      from: typeof input?.from === "string" ? input.from : "",
      to: typeof input?.to === "string" ? input.to : "",
      recipients: parseRecipients(input?.recipients),
      copy,
      message: typeof input?.message === "string" ? input.message.slice(0, 5000) : "",
      staffId: ctx.staffId,
    });
    const outcome = describePack(pack, copy);
    return outcome.ok ? { ok: true, message: outcome.text } : { ok: false, error: outcome.text };
  } catch (caught) {
    return failure(caught);
  }
}

export async function saveMonthlyInvoiceEmailAction(input: {
  enabled?: unknown;
  recipients?: unknown;
  copy?: unknown;
}): Promise<MoneyActionResult> {
  try {
    const ctx = await gate();
    const enabled = input?.enabled === true;
    // Addresses are kept when it is switched off, so switching back on needs no retyping.
    const typed = typeof input?.recipients === "string" ? input.recipients.trim() : "";
    const recipients = enabled || typed ? parseRecipients(typed) : [];
    const copy = input?.copy === "owner" ? "owner" : "user";

    await mutateAs(ctx, {
      action: "billing.monthly_invoice_email",
      entityType: "SiteSetting",
      entityId: "billing.monthly-invoice-email",
      metadata: { enabled, recipients, copy },
      run: async (tx) => (await saveMonthlySetting({ enabled, recipients, copy, savedBy: ctx.staffId }, new Date(), tx)).after,
    });
    revalidatePath("/admin/payments");
    const { nextRun } = await readMonthlySetting();
    return {
      ok: true,
      message: enabled
        ? `Saved. The first automatic email goes on ${nextRun}, to ${recipients.join(", ")}.`
        : "Saved. The monthly email is off.",
    };
  } catch (caught) {
    return failure(caught);
  }
}
