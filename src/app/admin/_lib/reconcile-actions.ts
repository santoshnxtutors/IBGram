"use server";

import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/db";
import { parseSettlementReport } from "@/lib/money/settlement-import";

import { isResolutionKind } from "../reconciliation/resolutions";
import { runReconciliation, type ReconciliationRun } from "../reconciliation/run-reconciliation";
import { AccessDeniedError, isMissingTableError, requireCapability, requireConfirmed } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import { isPlaceholderStaffId } from "./work";

/**
 * Reconciliation: importing a settlement report, and closing a mismatch.
 *
 * Both return `{ ok }` or `{ error }` and neither throws, for the reason every
 * action module in this console does it: a thrown server action reaches the
 * browser as an opaque digest, so the person who just uploaded a settlement
 * report would not know whether it landed.
 *
 * The two actions are gated differently on purpose. Importing writes down what
 * the GATEWAY says — it changes no amount of ours and makes no decision, so
 * `money.view` is enough and finance ops can run it themselves. Resolving is
 * the judgement: it says "this discrepancy is accounted for", which is the
 * sentence somebody will read in six months when the quarter does not add up.
 * That one needs `money.approve` and a written reason.
 */

export type ReconcileActionResult =
  | { ok: true; message: string; run?: ReconciliationRun }
  | { ok: false; error: string };

const PATH = "/admin/reconciliation";

/**
 * Next's server-action body limit is 1MB by default, and hitting it produces a
 * framework error with nothing in it an operator could act on. Refused here
 * with a sentence instead, slightly under the limit to leave room for the rest
 * of the payload.
 */
const MAX_REPORT_CHARS = 900_000;

/**
 * Thrown inside the resolve transaction when the row was closed by somebody
 * else between the read and the write, so the whole thing — audit row included
 * — rolls back. An audit entry saying a person resolved a row they did not is
 * worse than no entry at all.
 */
class AlreadyResolvedError extends Error {}

function describe(caught: unknown): string {
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to do that.";
  }
  if (isMissingTableError(caught)) {
    return "The money tables are not available on this environment yet — the Phase 5 migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/**
 * Import a settlement report and reconcile it.
 *
 * Idempotent by construction: `SettlementRecord` carries
 * `@@unique([settlementRef, gatewayPaymentId])`, so uploading the same file
 * twice writes nothing the second time. That matters more than it sounds —
 * an operator who is unsure whether the first upload worked will upload it
 * again, and a mismatch queue with every row twice is a queue that gets
 * cleared by hand and stops being believed.
 */
export async function importSettlementAction(form: FormData): Promise<ReconcileActionResult> {
  try {
    /**
     * `payments.record`, not `money.view`.
     *
     * This is a WRITE: it creates SettlementRecord rows and can retire an open
     * money mismatch by re-matching it. Gating it on the capability that lets
     * somebody READ the money screens meant anyone who could look at the
     * reconciliation page could also clear its queue — which is the one place
     * a missing payment is supposed to stay visible until a human decides.
     */
    const ctx = await requireCapability("payments.record");

    const report = String(form.get("report") ?? "");
    if (!report.trim()) {
      return { ok: false, error: "Paste a settlement report, or choose the CSV Razorpay gave you." };
    }
    if (report.length > MAX_REPORT_CHARS) {
      return {
        ok: false,
        error:
          "That report is too large to upload in one go. Split it by settlement batch and import the parts.",
      };
    }

    const parsed = parseSettlementReport(report);
    if (parsed.lines.length === 0 && parsed.errors.length > 0) {
      // The whole file was unreadable — almost always the wrong export. Say so
      // with the parser's own first complaint rather than "0 lines imported".
      return { ok: false, error: `Nothing could be read from that report: ${parsed.errors[0]!.problem}` };
    }

    const run = await runReconciliation({
      lines: parsed.lines,
      errors: parsed.errors,
      ignored: parsed.ignored.length,
      ctx,
    });

    revalidatePath(PATH);
    return { ok: true, message: run.summary, run };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Close a mismatch with a reason.
 *
 * `requireConfirmed` holds the 8-character floor and `mutateAs` writes the
 * reason verbatim onto the audit row, so the queue cannot be emptied by
 * clicking. That is the whole point of the surface: a discrepancy between what
 * the gateway settled and what we recorded is either explained or it is still
 * open, and "somebody pressed a button" is not an explanation.
 */
export async function resolveMismatchAction(form: FormData): Promise<ReconcileActionResult> {
  try {
    const id = String(form.get("id") ?? "");
    const kind = String(form.get("resolution") ?? "");
    const reason = String(form.get("reason") ?? "");

    if (!id) return { ok: false, error: "Which queue row?" };
    if (!isResolutionKind(kind)) {
      return { ok: false, error: "Choose what kind of resolution this is." };
    }

    const ctx = await requireConfirmed("money.approve", reason);

    const before = await prisma.settlementRecord.findUnique({
      where: { id },
      select: {
        id: true,
        settlementRef: true,
        matchStatus: true,
        resolvedAt: true,
        resolvedById: true,
        resolution: true,
      },
    });
    if (!before) return { ok: false, error: "That queue row no longer exists." };
    if (before.resolvedAt) return { ok: true, message: "Already resolved." };
    if (before.matchStatus === "matched") {
      // Not in the queue, so there is nothing to explain. Refused rather than
      // allowed, because a resolution against a line that agreed is a note
      // nobody will ever understand.
      return { ok: false, error: "That line matched, so there is nothing to resolve." };
    }

    const trimmed = reason.trim();

    await mutateAs(ctx, {
      action: "settlement.resolve",
      entityType: "SettlementRecord",
      entityId: id,
      reason: trimmed,
      before,
      metadata: { matchStatus: before.matchStatus, resolution: kind },
      run: async (tx) => {
        // `resolvedAt: null` belongs in the WHERE, not only in the read above:
        // two people resolving the same row at once both pass that read, and
        // the second write would overwrite the first one's reason — losing the
        // explanation while leaving the row looking explained. `updateMany`
        // because `resolvedAt` is not part of a unique key.
        const { count } = await tx.settlementRecord.updateMany({
          where: { id, resolvedAt: null },
          data: {
            resolvedAt: new Date(),
            // The cutover owner signs in with a synthetic `env:` staff id that
            // has no StaffMember row, and writing it into this foreign key
            // fails the whole transaction for the one account that holds every
            // capability. Left null in that case; the audit row written in the
            // same transaction still names who did it.
            resolvedById: isPlaceholderStaffId(ctx.staffId) ? null : ctx.staffId,
            resolution: `${kind}: ${trimmed}`,
          },
        });
        if (count === 0) throw new AlreadyResolvedError();
        return count;
      },
    });

    revalidatePath(PATH);
    return { ok: true, message: "Resolved." };
  } catch (caught) {
    if (caught instanceof AlreadyResolvedError) {
      revalidatePath(PATH);
      return { ok: true, message: "Already resolved." };
    }
    return { ok: false, error: describe(caught) };
  }
}
