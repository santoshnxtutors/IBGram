import { BankKeyError, readKey, readStoredUpi } from "@/app/(dashboard)/tutor/_lib/bank-details";
import { prisma } from "@/lib/db";
import { isMissingColumnError, isMissingTableError } from "@/lib/db-errors";
import { add, formatMoney, toMoney, zero, type Money } from "@/lib/money/decimal";

/**
 * Where a tutor's payout goes, and whether it may go yet.
 *
 * Two rules the tutor set and the payout desk never read:
 *
 *   - **A destination.** Bank transfer needs the `TutorBankAccount` the tutor
 *     saved under Settings; UPI needs the UPI id they saved under Payouts.
 *     Approving or paying a statement with nowhere to send it is a transfer
 *     typed from memory or from a chat message, which is how money reaches a
 *     stranger. "manual" (cash, cheque, an overseas wire) is the staff's own
 *     declared exception and carries the bank reference like any other.
 *   - **A minimum.** "Hold my payout until it reaches X" is promised on
 *     /tutor/payouts. A statement stays a draft — nothing is lost, its
 *     earnings are on it — until the tutor's unpaid statements together reach
 *     the minimum. Each period's run drafts the next one, so the total grows
 *     and the hold lifts by itself; removing the minimum lifts it at once.
 *
 * Bank and UPI are Indian rails (IFSC, VPA), so the approval-time destination
 * rule applies to rupee statements; an overseas tutor is paid "manual".
 */

export type PayoutMethod = "bank" | "upi" | "manual";

export const PAYOUT_METHODS: readonly PayoutMethod[] = ["bank", "upi", "manual"];

export function isPayoutMethod(value: string): value is PayoutMethod {
  return (PAYOUT_METHODS as readonly string[]).includes(value);
}

export const METHOD_LABEL: Record<PayoutMethod, string> = {
  bank: "Bank transfer",
  upi: "UPI",
  manual: "Manual (cash, cheque or overseas transfer)",
};

export type Payee = {
  /** The tutor's own choice; "bank" when they never made one. */
  method: PayoutMethod;
  upiId: string | null;
  /** The masked account. The number itself is only ever read by the reveal. */
  bank: { accountName: string; accountMask: string; bankName: string | null } | null;
  /** In the tutor's own currency. Null: pay whatever is owed. */
  minimum: Money | null;
  currency: string;
  /** Which of the two tables is not on this database yet, in words. */
  unmigrated: string | null;
};

const MIGRATION_NOTE: Record<"bank" | "preferences" | "upiKey", string> = {
  bank: "Bank details are not switched on in this database yet (database/migrations/teacher/002-tutor-bank-account.sql).",
  preferences:
    "Payout preferences are not switched on in this database yet (database/migrations/teacher/003-tutor-payout-preferences.sql).",
  upiKey:
    "The tutor's UPI id is stored encrypted and this server cannot read it: BANK_DETAILS_KEY is missing or is not the key it was saved with.",
};

/**
 * The UPI id as the tutor typed it. Saved encrypted since the payout-details
 * change (`readStoredUpi`); older rows are plain text and read as they are.
 * Throws `BankKeyError` when it is encrypted and this server cannot read it.
 */
function storedUpi(stored: string | null | undefined): string | null {
  const raw = process.env.BANK_DETAILS_KEY;
  return readStoredUpi(stored, raw ? readKey(raw) : null);
}

/** Why `method` cannot be used for this tutor, or null when it can. */
export function destinationProblem(method: PayoutMethod, payee: Payee): string | null {
  if (method === "manual") return null;
  if (method === "upi") {
    if (payee.upiId) return null;
    if (payee.unmigrated === MIGRATION_NOTE.upiKey) return payee.unmigrated;
    return "The tutor has no UPI id on file. They add one under Payouts; until then, pay by bank or record a manual payment.";
  }
  if (payee.bank) return null;
  // Only the bank table's absence explains a missing account; a missing
  // preferences column does not.
  if (payee.unmigrated === MIGRATION_NOTE.bank) return payee.unmigrated;
  return "The tutor has no bank account on file. They add it under Settings → Bank details; until then this cannot be paid by bank transfer.";
}

/**
 * Held below the tutor's minimum?
 *
 * `unpaid` is every draft and approved statement of theirs in the minimum's
 * currency, this one included — what one transfer would carry. A statement in
 * another currency is not comparable with the minimum and is never held.
 */
export function holdProblem(payee: Payee, currency: string, unpaid: Money): string | null {
  if (!payee.minimum || payee.minimum.isZero()) return null;
  if (currency.trim().toUpperCase() !== payee.currency.trim().toUpperCase()) return null;
  if (!unpaid.lessThan(payee.minimum)) return null;
  return `Held: the tutor asked to be paid once ${formatMoney(payee.minimum, payee.currency)} is owed, and ${formatMoney(unpaid, payee.currency)} is owed so far. It carries forward until a later period's statement takes the total past the minimum.`;
}

/** UPI ids are personal: the handle stays readable, the name does not. */
export function maskUpi(upiId: string): string {
  const at = upiId.lastIndexOf("@");
  const name = at > 0 ? upiId.slice(0, at) : upiId;
  const handle = at > 0 ? upiId.slice(at) : "";
  const shown = name.length > 4 ? 2 : 0;
  return `${name.slice(0, shown)}${"•".repeat(Math.max(3, name.length - shown))}${handle}`;
}

/** Everything about where one tutor is paid, minus the account number. */
export async function loadPayee(tutorId: string): Promise<Payee> {
  let unmigrated: string | null = null;

  let tutor: {
    currency: string;
    payoutMethod: string;
    payoutUpiId: string | null;
    payoutMinimum: unknown;
  } | null;
  try {
    tutor = await prisma.tutor.findUnique({
      where: { id: tutorId },
      select: { currency: true, payoutMethod: true, payoutUpiId: true, payoutMinimum: true },
    });
  } catch (caught) {
    if (!isMissingColumnError(caught)) throw caught;
    unmigrated = MIGRATION_NOTE.preferences;
    const row = await prisma.tutor.findUnique({ where: { id: tutorId }, select: { currency: true } });
    tutor = row ? { currency: row.currency, payoutMethod: "bank", payoutUpiId: null, payoutMinimum: null } : null;
  }

  let bank: Payee["bank"] = null;
  try {
    bank = await prisma.tutorBankAccount.findUnique({
      where: { tutorId },
      select: { accountName: true, accountMask: true, bankName: true },
    });
  } catch (caught) {
    if (!isMissingTableError(caught)) throw caught;
    unmigrated = MIGRATION_NOTE.bank;
  }

  let upiId: string | null = null;
  try {
    upiId = storedUpi(tutor?.payoutUpiId);
  } catch {
    // Never ciphertext on screen, and never a guess: no UPI to pay to, and why.
    unmigrated = MIGRATION_NOTE.upiKey;
  }

  const method = tutor?.payoutMethod ?? "bank";
  return {
    method: isPayoutMethod(method) ? method : "bank",
    upiId,
    bank,
    minimum: tutor?.payoutMinimum === null || tutor?.payoutMinimum === undefined ? null : toMoney(tutor.payoutMinimum),
    currency: tutor?.currency || "INR",
    unmigrated,
  };
}

/** The sum of a tutor's draft and approved statements in one currency. */
export async function unpaidTotal(tutorId: string, currency: string): Promise<Money> {
  const rows = await prisma.payout.findMany({
    where: { tutorId, currency, status: { in: ["draft", "approved"] } },
    select: { netAmount: true },
    // Monthly statements: ten years of unpaid ones is already absurd.
    take: 120,
  });
  return rows.length ? add(...rows.map((row) => toMoney(row.netAmount))) : zero();
}

/**
 * Is the transfer about to be recorded below the tutor's minimum?
 *
 * Approval counts drafts too, so it alone lets the first of two carried-forward
 * statements be sent by itself. What one transfer under `reference` can carry
 * is the approved statements plus those already recorded paid under it.
 */
export async function transferHold(
  payee: Payee,
  statement: { tutorId: string; currency: string },
  reference: string,
): Promise<string | null> {
  if (!payee.minimum || payee.minimum.isZero()) return null;
  const { tutorId, currency } = statement;
  const rows = await prisma.payout.findMany({
    where: { tutorId, currency, OR: [{ status: "approved" }, { status: "paid", reference }] },
    select: { netAmount: true },
    take: 120,
  });
  const carried = rows.length ? add(...rows.map((row) => toMoney(row.netAmount))) : zero();
  if (!holdProblem(payee, currency, carried)) return null;
  return `Held: the tutor asked for at least ${formatMoney(payee.minimum, payee.currency)} per transfer, and the approved statements come to ${formatMoney(carried, currency)}. Approve their other statements first, send them as one transfer, and record each under the same reference.`;
}

/**
 * Why this statement may not be approved, beyond its arithmetic: no
 * destination for the tutor's chosen method, or held below their minimum.
 */
export async function approvalBlockers(statement: { tutorId: string; currency: string }): Promise<{
  payee: Payee;
  blockers: string[];
}> {
  const payee = await loadPayee(statement.tutorId);
  const blockers: string[] = [];

  if (statement.currency.trim().toUpperCase() === "INR") {
    const destination = destinationProblem(payee.method, payee);
    if (destination) blockers.push(destination);
  }

  if (payee.minimum && !payee.minimum.isZero()) {
    const held = holdProblem(payee, statement.currency, await unpaidTotal(statement.tutorId, statement.currency));
    if (held) blockers.push(held);
  }

  return { payee, blockers };
}

/**
 * Of these tutors, how many are now held below their minimum — read after a
 * run has written its drafts, so their unpaid totals include them. Two reads
 * for the whole run, not two per tutor.
 */
export async function heldAfterRun(tutorIds: string[]): Promise<number> {
  if (tutorIds.length === 0) return 0;

  let tutors: { id: string; currency: string; payoutMinimum: unknown }[];
  try {
    tutors = await prisma.tutor.findMany({
      where: { id: { in: tutorIds }, payoutMinimum: { gt: 0 } },
      select: { id: true, currency: true, payoutMinimum: true },
    });
  } catch (caught) {
    // No preferences column yet means nobody has a minimum.
    if (isMissingColumnError(caught)) return 0;
    throw caught;
  }
  if (tutors.length === 0) return 0;

  const unpaid = await prisma.payout.findMany({
    where: { tutorId: { in: tutors.map((tutor) => tutor.id) }, status: { in: ["draft", "approved"] } },
    select: { tutorId: true, currency: true, netAmount: true },
  });

  let held = 0;
  for (const tutor of tutors) {
    const rows = unpaid.filter((row) => row.tutorId === tutor.id && row.currency === tutor.currency);
    if (rows.length === 0) continue;
    if (add(...rows.map((row) => toMoney(row.netAmount))).lessThan(toMoney(tutor.payoutMinimum))) held += 1;
  }
  return held;
}

/** The bank row with its ciphertext and the UPI id, for the audited reveal only. */
export async function loadPayeeSecret(tutorId: string): Promise<{
  bank: { accountName: string; ifsc: string; bankName: string | null; secret: string } | null;
  upiId: string | null;
}> {
  let bank: { accountName: string; ifsc: string; bankName: string | null; secret: string } | null = null;
  try {
    bank = await prisma.tutorBankAccount.findUnique({
      where: { tutorId },
      select: { accountName: true, ifsc: true, bankName: true, secret: true },
    });
  } catch (caught) {
    if (!isMissingTableError(caught)) throw caught;
  }

  let upiId: string | null = null;
  try {
    const row = await prisma.tutor.findUnique({ where: { id: tutorId }, select: { payoutUpiId: true } });
    upiId = storedUpi(row?.payoutUpiId);
  } catch (caught) {
    // A UPI id this server cannot decrypt is refused in words by the caller
    // (`BankKeyError`), the same as an unreadable account number.
    if (caught instanceof BankKeyError) throw caught;
    if (!isMissingColumnError(caught)) throw caught;
  }

  return { bank, upiId };
}
