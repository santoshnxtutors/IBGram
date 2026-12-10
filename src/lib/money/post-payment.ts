import { prisma } from "@/lib/db";

import { commissionFor, type CommissionRuleInput } from "./commission";
import { toMoney } from "./decimal";
import { ACCOUNTS, buildTransaction, recordPayment, toStoredEntries } from "./ledger";

/**
 * Putting a gateway payment into the ledger.
 *
 * This exists because it was missing, and the gap was invisible: the admin
 * console's own writers (manual payment, mark-as-paid, refund, package sale,
 * session delivery, payout) all posted correctly, but `syncPayment` — the only
 * writer that marks a REAL Razorpay payment paid — wrote the status and
 * nothing else. The result on production was 14 paid payments and zero
 * `LedgerEntry` rows.
 *
 * Nothing caught it because every check was about BALANCE, and an empty table
 * balances perfectly. `unbalancedGroups` returned `[]`, the live test "has a
 * ledger in which every transaction balances" passed, and both were true and
 * meaningless. The spec's "every rupee traces to a student, tutor, package and
 * ledger entry" was failing for every rupee that had actually been taken.
 *
 * Two things this must get right, because getting either wrong is worse than
 * the gap it fixes:
 *
 *   1. **Idempotent.** A webhook retry, the result page and a manual sync can
 *      all land on the same payment. Posting twice would claim the money
 *      arrived twice, and each group would balance, so nothing downstream
 *      would notice.
 *   2. **The same commission the payout will use.** The ledger credits
 *      `tutor_payable` here and the payout run debits it later. If the two
 *      resolve commission differently, the liability never nets to zero and
 *      the discrepancy grows with every payment.
 */

/** Payments whose ledger group is written. Nothing else has moved money. */
const POSTABLE_STATUS = "paid";

export type PostResult =
  | { posted: true; txnId: string; commission: string; tutorShare: string }
  | { posted: false; reason: string };

/**
 * The commission context a payout will later resolve with.
 *
 * Deliberately identical to `payout-actions.ts` — tutor id plus the tutor's
 * highest-priority active city — so the rate credited here is the rate debited
 * there. A `Payment` carries no subject, so a subject-scoped rule cannot match
 * an online payment; that is a known limit of the data, not a choice here.
 * The payments desk books with it too (`recordManualPaymentAction`,
 * `markPaidAction`), and so does a refund of a payment that has no booking.
 */
export async function contextFor(tutorId: string | null, on: Date) {
  if (!tutorId) return { tutorId: null, citySlug: null, subject: null, appliesTo: "tuition", on };

  const location = await prisma.tutorLocation
    .findFirst({
      where: { tutorId, isActive: true },
      orderBy: [{ priority: "desc" }, { citySlug: "asc" }],
      select: { citySlug: true },
    })
    .catch(() => null);

  return { tutorId, citySlug: location?.citySlug ?? null, subject: null, appliesTo: "tuition", on };
}

/**
 * Write the ledger group for a payment, once.
 *
 * Returns rather than throws on every refusal: the caller is a webhook and a
 * result page, and failing the payment flow because the bookkeeping could not
 * be written would turn an accounting problem into a customer who thinks their
 * payment failed. The payment row is already correct; this is the second half.
 */
export async function postPaymentToLedger(paymentId: string): Promise<PostResult> {
  try {
    const payment = await prisma.payment.findUnique({
      where: { id: paymentId },
      select: {
        id: true,
        status: true,
        amount: true,
        currency: true,
        tutorId: true,
        paidAt: true,
        createdAt: true,
        orderId: true,
      },
    });

    if (!payment) return { posted: false, reason: "no such payment" };
    if (payment.status !== POSTABLE_STATUS) {
      return { posted: false, reason: `status is ${payment.status}, not paid` };
    }

    const rules = await prisma.commissionRule.findMany({ where: { enabled: true } });
    const earnedAt = payment.paidAt ?? payment.createdAt;

    const split = commissionFor(
      toMoney(payment.amount),
      rules.map(
        (rule): CommissionRuleInput => ({
          id: rule.id,
          scope: rule.scope,
          refId: rule.refId,
          percentage: rule.percentage,
          flatFee: rule.flatFee,
          appliesTo: rule.appliesTo,
          priority: rule.priority,
          effectiveFrom: rule.effectiveFrom,
          effectiveTo: rule.effectiveTo,
          enabled: rule.enabled,
        }),
      ),
      await contextFor(payment.tutorId, earnedAt),
    );

    const txnId = `pay_${payment.id}`;

    return await prisma.$transaction(async (tx): Promise<PostResult> => {
      // The lock `createPackage` takes on this payment: a package and this
      // group can then never both miss each other.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${payment.id}))`;

      /**
       * The idempotence guard, read under the lock before anything is written.
       *
       * Keyed on `(refType, refId)`, which `LedgerEntry` indexes. A unique
       * constraint would be better still, but `txnId` is shared across the rows
       * of one group by design, so uniqueness cannot live on a single column.
       */
      const already = await tx.ledgerEntry.count({ where: { refType: "Payment", refId: payment.id } });
      if (already > 0) return { posted: false, reason: "already posted" };

      // A payment that bought a package (posted late, or by `backfillLedger`)
      // is not earned yet: `recordSessionDelivered` credits the tutor lesson by
      // lesson. Splitting it here as well is how a tutor got paid twice.
      const pkg = await tx.tuitionPackage.findFirst({ where: { paymentId: payment.id }, select: { id: true } });
      if (pkg) {
        const entries = buildTransaction({
          txnId,
          refType: "Payment",
          refId: payment.id,
          currency: payment.currency,
          entryDate: earnedAt,
          note: `${payment.orderId} — package ${pkg.id}, held until taught`,
          lines: [
            { account: ACCOUNTS.cash, debit: split.gross },
            { account: ACCOUNTS.deferredRevenue, credit: split.gross },
          ],
        });
        await tx.ledgerEntry.createMany({ data: toStoredEntries(entries) });
        return { posted: true, txnId, commission: "0.00", tutorShare: "0.00" };
      }

      const entries = recordPayment({
        txnId,
        paymentId: payment.id,
        gross: split.gross,
        commission: split.commission,
        // The gateway fee is not in the payment row and Razorpay reports it only
        // on the settlement report. It is posted during reconciliation instead
        // of guessed here, so `cash` is briefly overstated by the fee and is
        // corrected when the settlement lands.
        currency: payment.currency,
        entryDate: earnedAt,
        note: `${payment.orderId} — ${split.source}`,
      });
      await tx.ledgerEntry.createMany({ data: toStoredEntries(entries) });

      return {
        posted: true,
        txnId,
        commission: split.commission.toFixed(2),
        tutorShare: split.net.toFixed(2),
      };
    });
  } catch (error) {
    // Includes the case where the Phase 5 tables are absent on an environment
    // that has not run the migration. The payment itself is unaffected.
    return {
      posted: false,
      reason: error instanceof Error ? error.message : "could not post to the ledger",
    };
  }
}

/**
 * Post every paid payment that has no ledger group.
 *
 * The backfill for the gap above: 14 real payments were taken before this
 * existed, and without them the ledger describes a business that started
 * trading today. Safe to run repeatedly — each payment is skipped once it has
 * a group.
 *
 * Commission is resolved as of each payment's own date, so a rule that changed
 * since is applied the way it was then rather than retroactively.
 */
export async function backfillLedger(limit = 500): Promise<{
  scanned: number;
  posted: number;
  skipped: Array<{ paymentId: string; reason: string }>;
}> {
  const payments = await prisma.payment.findMany({
    where: { status: POSTABLE_STATUS },
    orderBy: { createdAt: "asc" },
    take: limit,
    select: { id: true },
  });

  let posted = 0;
  const skipped: Array<{ paymentId: string; reason: string }> = [];

  for (const payment of payments) {
    const result = await postPaymentToLedger(payment.id);
    if (result.posted) posted += 1;
    else skipped.push({ paymentId: payment.id, reason: result.reason });
  }

  return { scanned: payments.length, posted, skipped };
}
