"use server";

import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/db";
import { formatMoney, toMoney, toStored } from "@/lib/money/decimal";

import { AccessDeniedError, isMissingTableError, requireConfirmed } from "../_lib/access";
import { AuditRequiredError, mutateAs } from "../_lib/audit";
import { isPlaceholderStaffId } from "../_lib/work";

/**
 * Deciding a refund, from the approvals queue.
 *
 * The queue is the spec's single place for every money decision, which only
 * means anything if the decision can actually be taken here — a queue that
 * lists pending refunds and sends you elsewhere to approve them is a report.
 *
 * This is the approval step only. It does not call the gateway and it writes
 * no ledger entries: the money has not moved yet, and booking a refund that
 * Razorpay later rejects would put a reversal in the ledger for cash that
 * never left. Settlement is a separate, later step against the gateway's own
 * confirmation.
 */

export type ApprovalResult = { ok: true; message: string } | { ok: false; error: string };

// /admin/refunds included: the refunds desk lists the same rows, so a decision
// taken here has to stop showing as waiting there.
const PATHS = ["/admin/approvals", "/admin/payments", "/admin/refunds"] as const;

/**
 * Next signals control flow by throwing an Error carrying a `digest`, and
 * `requireCapability` calls `notFound()`. Read here so a capability refusal
 * becomes a sentence instead of `NEXT_HTTP_ERROR_FALLBACK;404` in the dialog;
 * any other digest is a `redirect()` and has to keep travelling.
 */
function describe(caught: unknown): string {
  const digest =
    typeof caught === "object" && caught !== null && typeof (caught as { digest?: unknown }).digest === "string"
      ? (caught as { digest: string }).digest
      : null;
  if (digest) {
    if (!digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")) throw caught;
    return "You do not have access to approve money.";
  }
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to approve money.";
  }
  if (isMissingTableError(caught)) {
    return "The money tables are not available on this environment yet — the Phase 5 migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/**
 * Approve or decline a requested refund.
 *
 * One function for both outcomes because they share every guard that matters:
 * the typed reason, the capability, the state check and the compare-and-set.
 * Splitting them would mean maintaining those four things twice.
 */
export async function decideRefundAction(form: FormData): Promise<ApprovalResult> {
  try {
    const id = String(form.get("id") ?? "");
    const decision = String(form.get("decision") ?? "");
    const reason = String(form.get("reason") ?? "");
    if (!id) return { ok: false, error: "Which refund?" };
    if (decision !== "approved" && decision !== "declined") {
      return { ok: false, error: "A refund is either approved or declined." };
    }

    const ctx = await requireConfirmed("money.approve", reason);

    if (isPlaceholderStaffId(ctx.staffId)) {
      // `Refund.approvedById` is a foreign key to StaffMember and the cutover
      // owner's `env:` id has no row. Refused in words rather than as raw
      // driver text for the one account that holds every capability.
      return {
        ok: false,
        error: "That sign-in has no staff record yet, so a decision cannot be attributed to it.",
      };
    }

    const refund = await prisma.refund.findUnique({
      where: { id },
      select: { id: true, status: true, amount: true, currency: true, paymentId: true, requestedById: true },
    });
    if (!refund) return { ok: false, error: "That refund request no longer exists." };
    if (refund.status === decision) return { ok: true, message: `Already ${decision}.` };
    if (refund.status !== "requested") {
      return { ok: false, error: `A ${refund.status} refund cannot be decided again.` };
    }

    /**
     * Nobody approves their own refund — the same control `approveRefundAction`
     * holds on /admin/refunds, enforced here too.
     *
     * Without it this queue is a way around it: the person who asked for the
     * money is refused on the refunds desk and granted on the approvals page,
     * and request-plus-approval by one account is the whole failure the
     * separation exists to stop. Declining your own request stays allowed —
     * withdrawing it takes nothing out of the business.
     */
    if (decision === "approved" && refund.requestedById === ctx.staffId) {
      return {
        ok: false,
        error: "You asked for this refund, so somebody else has to approve it. That separation is the control.",
      };
    }

    const now = new Date();
    await mutateAs(ctx, {
      action: decision === "approved" ? "refund.approve" : "refund.decline",
      entityType: "Refund",
      entityId: id,
      reason,
      before: { status: refund.status },
      after: { status: decision },
      metadata: { amount: toStored(toMoney(refund.amount)), paymentId: refund.paymentId },
      run: async (tx) => {
        // Compare-and-set, so two reviewers clicking at once cannot both
        // succeed — one refund decided twice is one refund paid twice.
        const changed = await tx.refund.updateMany({
          where: { id, status: "requested" },
          data:
            decision === "approved"
              ? { status: "approved", approvedById: ctx.staffId, approvedAt: now }
              : { status: "declined", approvedById: ctx.staffId, declineReason: reason },
        });
        if (changed.count !== 1) {
          throw new Error("Somebody else decided this refund a moment ago. Reload and look again.");
        }
        return changed;
      },
    });

    for (const path of PATHS) revalidatePath(path);

    const amount = formatMoney(toMoney(refund.amount), refund.currency);
    return {
      ok: true,
      message:
        decision === "approved"
          ? `Approved ${amount}. The gateway has not been called yet — settle it when the refund is confirmed.`
          : `Declined ${amount}. The requester is shown your reason.`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}
