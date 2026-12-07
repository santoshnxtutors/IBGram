"use server";

import { AccessDeniedError, isMissingTableError } from "./access";
import { AuditRequiredError } from "./audit";
import { InlineEditRefusedError, editInline } from "./inline-edit";

/**
 * The server action behind an editable ledger cell.
 *
 * Returns a result object instead of throwing: a thrown error in a server
 * action reaches the browser as an opaque digest in production, so "that is not
 * a status this field accepts" would arrive as "An error occurred in the Server
 * Components render" and the cell would have nothing to show the operator.
 *
 * Nothing is revalidated on success. The cell already holds the value it saved,
 * and refreshing the whole table after a status move would pull the row out
 * from under the person who just edited it whenever the table is filtered by
 * that very column.
 */

export type InlineEditResult = { ok: true; value: string } | { ok: false; error: string };

/**
 * Next's own control-flow throws carry a `NEXT_` digest and must keep
 * propagating: `requireCapability` denies by calling `notFound()`, and
 * swallowing that would turn the console's deny-by-404 into a cell that quietly
 * says "something went wrong".
 */
function isNextControlFlow(error: unknown): boolean {
  const digest = (error as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && digest.startsWith("NEXT_");
}

export async function editInlineAction(form: FormData): Promise<InlineEditResult> {
  try {
    const value = await editInline({
      key: String(form.get("key") ?? ""),
      id: String(form.get("id") ?? ""),
      value: String(form.get("value") ?? ""),
      reason: String(form.get("reason") ?? ""),
    });
    return { ok: true, value };
  } catch (error) {
    if (isNextControlFlow(error)) throw error;
    if (error instanceof InlineEditRefusedError) return { ok: false, error: error.message };
    if (error instanceof AuditRequiredError) return { ok: false, error: error.message };
    if (error instanceof AccessDeniedError) {
      return {
        ok: false,
        error:
          error.reason === "no-reason"
            ? "Write a reason of at least 8 characters — it goes on the audit trail."
            : "You do not have the capability to change this.",
      };
    }
    if (isMissingTableError(error)) {
      return {
        ok: false,
        error: "Editing in place is not available yet — the Phase 2 tables have not been migrated here.",
      };
    }
    console.error("[inline-edit] save failed", error);
    return { ok: false, error: "That did not save. Nothing was changed." };
  }
}
