import { add, equals, round, toMoney, zero, type Money } from "./decimal";

/**
 * Double-entry bookkeeping.
 *
 * Every transaction writes a GROUP of entries whose debits equal its credits.
 * That single rule is what makes the ledger checkable: you do not have to
 * trust any individual write, you only have to verify that each group sums to
 * zero, which `isBalanced` does and the tests assert over every builder here.
 *
 * Pure. These functions shape entries; the caller writes them, inside the same
 * transaction as the thing they describe.
 *
 * The accounts are deliberately few. A chart of accounts that nobody can hold
 * in their head gets misposted, and a misposted ledger is worse than none
 * because it looks authoritative.
 */

export const ACCOUNTS = {
  /** Money actually held — gateway balance and bank. */
  cash: "cash",
  /** What students owe us. */
  receivable: "receivable",
  /** Revenue IB Gram keeps. */
  commission: "commission",
  /** What we owe tutors but have not yet paid. */
  tutorPayable: "tutor_payable",
  /** Money returned to students. */
  refunds: "refunds",
  /** Gateway fees. */
  fees: "fees",
  /** Tax collected, held for the authority. */
  tax: "tax",
  /** Sessions sold but not yet delivered — a liability, not revenue. */
  deferredRevenue: "deferred_revenue",
} as const;

export type Account = (typeof ACCOUNTS)[keyof typeof ACCOUNTS];

const VALID_ACCOUNTS = new Set<string>(Object.values(ACCOUNTS));

export class LedgerError extends Error {}

export type EntryDraft = {
  account: Account;
  debit: Money;
  credit: Money;
  currency: string;
  refType: string;
  refId: string;
  txnId: string;
  note?: string;
  entryDate: Date;
};

export type EntryInput = {
  account: Account;
  /** Exactly one of these per line. A line with both is a posting error. */
  debit?: Money | number | string;
  credit?: Money | number | string;
};

export type TransactionInput = {
  txnId: string;
  refType: string;
  refId: string;
  currency?: string;
  entryDate: Date;
  note?: string;
  lines: readonly EntryInput[];
};

/**
 * Build one transaction's entries, refusing anything that cannot balance.
 *
 * Validation happens HERE rather than at the database, because a constraint
 * can only reject a single row and the invariant is about a group. By the time
 * an unbalanced group reaches Postgres it is already too late to say which of
 * its rows was wrong.
 */
export function buildTransaction(input: TransactionInput): EntryDraft[] {
  if (!input.txnId?.trim()) throw new LedgerError("A transaction needs an id to group its entries.");
  if (input.lines.length < 2) {
    // One-sided bookkeeping is single-entry wearing a double-entry schema.
    throw new LedgerError("A transaction needs at least two entries — one debit and one credit.");
  }

  const currency = input.currency ?? "INR";
  const drafts: EntryDraft[] = [];

  for (const line of input.lines) {
    if (!VALID_ACCOUNTS.has(line.account)) {
      throw new LedgerError(`Unknown account "${line.account}".`);
    }

    const hasDebit = line.debit !== undefined && line.debit !== null;
    const hasCredit = line.credit !== undefined && line.credit !== null;
    if (hasDebit === hasCredit) {
      throw new LedgerError(
        `Each entry is either a debit or a credit, never both or neither (account "${line.account}").`,
      );
    }

    const amount = round(toMoney(hasDebit ? line.debit : line.credit));
    if (amount.isNegative()) {
      // A negative debit is a credit written the wrong way round. Allowing it
      // would make the sign the source of truth instead of the column, and
      // every total would need to know which convention each row used.
      throw new LedgerError("An entry amount is never negative — use the other column.");
    }
    if (amount.isZero()) {
      throw new LedgerError(`A zero entry records nothing (account "${line.account}").`);
    }

    drafts.push({
      account: line.account,
      debit: hasDebit ? amount : zero(),
      credit: hasCredit ? amount : zero(),
      currency,
      refType: input.refType,
      refId: input.refId,
      txnId: input.txnId,
      note: input.note,
      entryDate: input.entryDate,
    });
  }

  if (!isBalanced(drafts)) {
    const { debits, credits } = totals(drafts);
    throw new LedgerError(
      `Transaction does not balance: debits ${debits.toFixed(2)} vs credits ${credits.toFixed(2)}.`,
    );
  }

  return drafts;
}

export function totals(entries: readonly { debit: Money; credit: Money }[]): {
  debits: Money;
  credits: Money;
} {
  return {
    debits: round(add(...entries.map((entry) => entry.debit))),
    credits: round(add(...entries.map((entry) => entry.credit))),
  };
}

/** Do these entries sum to zero? */
export function isBalanced(entries: readonly { debit: Money; credit: Money }[]): boolean {
  const { debits, credits } = totals(entries);
  return equals(debits, credits);
}

/**
 * Every transaction group that does not balance.
 *
 * The audit this ledger exists to support: run it over everything and the
 * answer must be an empty array. Returned as a list rather than a boolean so
 * the mismatch queue can name the groups.
 */
export function unbalancedGroups(
  entries: readonly { txnId: string; debit: Money; credit: Money }[],
): Array<{ txnId: string; debits: Money; credits: Money; difference: Money }> {
  const byTxn = new Map<string, Array<{ debit: Money; credit: Money }>>();
  for (const entry of entries) {
    const group = byTxn.get(entry.txnId) ?? [];
    group.push(entry);
    byTxn.set(entry.txnId, group);
  }

  const out: Array<{ txnId: string; debits: Money; credits: Money; difference: Money }> = [];
  for (const [txnId, group] of byTxn) {
    const { debits, credits } = totals(group);
    if (!equals(debits, credits)) {
      out.push({ txnId, debits, credits, difference: round(debits.minus(credits)) });
    }
  }
  // Deterministic order, so two runs of the audit report the same list.
  return out.sort((a, b) => a.txnId.localeCompare(b.txnId));
}

/* -------------------------------------------------------------------------- */
/* The transactions this business actually performs                           */
/* -------------------------------------------------------------------------- */

/**
 * A student pays.
 *
 * Cash in, split between what we keep, what the tutor is owed, and the
 * gateway's fee. The tutor's share is a LIABILITY the moment the money lands,
 * not when we get round to paying it — booking it later is how a payout run
 * discovers money it did not know it owed.
 */
export function recordPayment(input: {
  txnId: string;
  paymentId: string;
  gross: Money | number | string;
  commission: Money | number | string;
  gatewayFee?: Money | number | string;
  currency?: string;
  entryDate: Date;
  note?: string;
}): EntryDraft[] {
  const gross = round(toMoney(input.gross));
  const commission = round(toMoney(input.commission));
  const fee = round(toMoney(input.gatewayFee ?? 0));
  const tutorShare = round(gross.minus(commission));

  if (tutorShare.isNegative()) {
    throw new LedgerError("Commission cannot exceed the payment.");
  }

  const lines: EntryInput[] = [{ account: ACCOUNTS.cash, debit: gross }];
  if (!commission.isZero()) lines.push({ account: ACCOUNTS.commission, credit: commission });
  if (!tutorShare.isZero()) lines.push({ account: ACCOUNTS.tutorPayable, credit: tutorShare });

  // The gateway fee is a separate pair: it reduces cash and is an expense. It
  // is NOT netted out of the tutor's share, because the tutor did not agree to
  // pay Razorpay's bill.
  if (!fee.isZero()) {
    lines.push({ account: ACCOUNTS.fees, debit: fee });
    lines.push({ account: ACCOUNTS.cash, credit: fee });
  }

  return buildTransaction({
    txnId: input.txnId,
    refType: "Payment",
    refId: input.paymentId,
    currency: input.currency,
    entryDate: input.entryDate,
    note: input.note,
    lines,
  });
}

/**
 * Money goes back to a student.
 *
 * Reverses the share as well as the cash: a refunded session is one the tutor
 * is no longer owed for. Leaving the payable untouched is how a tutor gets
 * paid for a class the student was refunded.
 */
export function recordRefund(input: {
  txnId: string;
  refundId: string;
  amount: Money | number | string;
  /** Portion clawed back from the tutor's payable. */
  fromTutorPayable?: Money | number | string;
  currency?: string;
  entryDate: Date;
  note?: string;
}): EntryDraft[] {
  const amount = round(toMoney(input.amount));

  /**
   * Branch on whether a split was GIVEN, not on what it works out to.
   *
   * `fromCommission` is the remainder, so for any positive refund it is only
   * zero when the tutor is bearing the whole thing. Deciding "was a source
   * named?" from the derived numbers therefore never picks the goodwill case.
   */
  const splitNamed = input.fromTutorPayable !== undefined && input.fromTutorPayable !== null;
  const fromTutor = splitNamed ? round(toMoney(input.fromTutorPayable)) : zero();
  const fromCommission = splitNamed ? round(amount.minus(fromTutor)) : zero();

  if (fromTutor.isNegative() || fromCommission.isNegative()) {
    throw new LedgerError("A refund split cannot be negative on either side.");
  }
  if (splitNamed && fromTutor.greaterThan(amount)) {
    throw new LedgerError("The tutor's share of a refund cannot exceed the refund.");
  }

  /**
   * Cash leaves ONCE.
   *
   * The debits name where the money comes from — clawed back from what the
   * tutor is owed, and given up from what we kept — and together they equal
   * the refund. Debiting a separate `refunds` account on top of those would
   * double the transaction: it would still balance, because the cash credit
   * would have to double to match, but the ledger would then claim twice as
   * much money moved as actually left the account.
   *
   * `refunds` is used only when the split names neither source, which is a
   * goodwill refund taken straight out of revenue.
   */
  const lines: EntryInput[] = splitNamed ? [] : [{ account: ACCOUNTS.refunds, debit: amount }];

  if (!fromTutor.isZero()) lines.push({ account: ACCOUNTS.tutorPayable, debit: fromTutor });
  if (!fromCommission.isZero()) lines.push({ account: ACCOUNTS.commission, debit: fromCommission });

  lines.push({ account: ACCOUNTS.cash, credit: amount });

  return buildTransaction({
    txnId: input.txnId,
    refType: "Refund",
    refId: input.refundId,
    currency: input.currency,
    entryDate: input.entryDate,
    note: input.note,
    lines,
  });
}

/**
 * A tutor is paid.
 *
 * Settles the liability booked at payment time: the payable goes down, cash
 * goes out. No revenue moves — that was recognised when the student paid.
 */
export function recordPayout(input: {
  txnId: string;
  payoutId: string;
  netAmount: Money | number | string;
  currency?: string;
  entryDate: Date;
  note?: string;
}): EntryDraft[] {
  const net = round(toMoney(input.netAmount));
  return buildTransaction({
    txnId: input.txnId,
    refType: "Payout",
    refId: input.payoutId,
    currency: input.currency,
    entryDate: input.entryDate,
    note: input.note,
    lines: [
      { account: ACCOUNTS.tutorPayable, debit: net },
      { account: ACCOUNTS.cash, credit: net },
    ],
  });
}

/**
 * Sessions sold but not yet taught.
 *
 * Held as deferred revenue, because a package is a promise. Recognising it as
 * revenue on the day it is sold overstates a good month and leaves nothing to
 * book when the teaching actually happens.
 */
export function recordPackageSale(input: {
  txnId: string;
  packageId: string;
  amount: Money | number | string;
  currency?: string;
  entryDate: Date;
  note?: string;
}): EntryDraft[] {
  const amount = round(toMoney(input.amount));
  return buildTransaction({
    txnId: input.txnId,
    refType: "TuitionPackage",
    refId: input.packageId,
    currency: input.currency,
    entryDate: input.entryDate,
    note: input.note,
    lines: [
      { account: ACCOUNTS.cash, debit: amount },
      { account: ACCOUNTS.deferredRevenue, credit: amount },
    ],
  });
}

/** A package session is delivered: the promise becomes earnings. */
export function recordSessionDelivered(input: {
  txnId: string;
  packageId: string;
  rate: Money | number | string;
  commission: Money | number | string;
  currency?: string;
  entryDate: Date;
  note?: string;
}): EntryDraft[] {
  const rate = round(toMoney(input.rate));
  const commission = round(toMoney(input.commission));
  const tutorShare = round(rate.minus(commission));

  if (tutorShare.isNegative()) throw new LedgerError("Commission cannot exceed the session rate.");

  const lines: EntryInput[] = [{ account: ACCOUNTS.deferredRevenue, debit: rate }];
  if (!commission.isZero()) lines.push({ account: ACCOUNTS.commission, credit: commission });
  if (!tutorShare.isZero()) lines.push({ account: ACCOUNTS.tutorPayable, credit: tutorShare });

  return buildTransaction({
    txnId: input.txnId,
    refType: "TuitionPackage",
    refId: input.packageId,
    currency: input.currency,
    entryDate: input.entryDate,
    note: input.note,
    lines,
  });
}

/**
 * A class is cancelled late, or missed, and the family is charged for it.
 *
 * ## Why this exists
 *
 * `cancelSessionAction` computed the fee, wrote it to
 * `TeachingSession.cancellationFee` and recorded it in audit metadata — and
 * posted nothing to the ledger. So the figure quoted to a parent, charged to
 * them and shown on the session was revenue the books had never heard of.
 * `/admin/finance` under-reported by the total of every late cancellation, and
 * the discrepancy was invisible: both numbers were individually correct, and
 * nothing compared them.
 *
 * ## Where the money comes from
 *
 * Two cases, and they are genuinely different transactions rather than a
 * detail:
 *
 * **The cancellation consumed a package session** (`fromDeferred`). The family
 * paid for that session up front, and `recordPackageSale` put the money in
 * `deferred_revenue` as a liability — a promise to teach. Cancelling late
 * discharges the promise without teaching, so the liability is released into
 * revenue. Debiting `receivable` here instead would bill a family a second
 * time for a session they had already paid for.
 *
 * **Nothing was consumed** — a one-off class, or a package that had no session
 * left to burn. No prepayment covers this, so the family now owes the fee:
 * `receivable`.
 *
 * ## Why all of it is commission
 *
 * `DEFAULT_POLICY` gives the tutor no share of a cancellation fee, so none is
 * credited to `tutor_payable`. That is a policy statement, not an oversight —
 * and it is deliberately not inferred from the session rate, because quietly
 * paying a tutor for a class they did not teach is the kind of thing nobody
 * notices until payouts are reconciled by hand. If the policy ever grows a
 * tutor share, it belongs in `CancellationPolicy` and then in this function's
 * signature, where it is visible.
 */
export function recordCancellationFee(input: {
  txnId: string;
  /** The `TeachingSession` this fee belongs to. */
  sessionId: string;
  fee: Money | number | string;
  /**
   * True when the cancellation consumed a prepaid package session, so the
   * money is already held as `deferred_revenue` rather than owed by the family.
   */
  fromDeferred: boolean;
  /**
   * What the consumed session was worth, when one was consumed.
   *
   * Required to discharge the right amount of liability: consuming a session
   * removes the obligation to teach it, so the whole value leaves
   * `deferred_revenue`, not just the fee. Omitted — or not greater than the
   * fee — and only the fee is released, which is correct for a cancellation
   * that consumed nothing.
   */
  sessionValue?: Money | number | string;
  currency?: string;
  entryDate: Date;
  note?: string;
}): EntryDraft[] {
  const fee = round(toMoney(input.fee));

  if (fee.isNegative()) throw new LedgerError("A cancellation fee cannot be negative.");

  /**
   * A waived fee posts nothing at all.
   *
   * An empty group rather than a zero-zero pair: a balanced row of zeroes
   * passes every reconciliation check and clutters the ledger with one entry
   * per cancellation inside the free window, which is most of them. The fee
   * being zero IS the record — it is on the session, with its explanation.
   */
  /**
   * When a prepaid session is consumed, the WHOLE session's value leaves
   * `deferred_revenue` — not just the fee.
   *
   * This released only the fee, while the package's `sessionsUsed` went up by
   * a whole session. The arithmetic of that: a 10 x 1,000 package with nine
   * delivered and the tenth cancelled late at a 50% fee left
   * `deferred_revenue` holding a 500 credit against a package with zero
   * deliverable sessions — a liability to teach a lesson that can never be
   * taught, sitting on the balance sheet for ever. `insights.ts` recognises
   * revenue from `deferred_revenue` debits, so it also under-reported by half
   * the value of every late-cancelled package session.
   *
   * The remainder above the fee is forfeited prepayment, and it is revenue:
   * the family paid for a lesson, the policy says the session is gone, and
   * nothing is refunded. Recognising it as commission is what keeps the books
   * balanced against a liability that has genuinely been discharged.
   *
   * **This is a policy statement and it deserves ratifying.** `fee` and
   * `consumesSession` are independent fields in `CancellationPolicy`, and a
   * partial fee combined with `consumesSession: true` means the family loses
   * a whole lesson while being told they were charged half. The alternative
   * reading — charge the fee and let the family keep the session — is equally
   * defensible, and would mean NOT consuming it rather than changing this
   * posting. Today's `DEFAULT_POLICY` sets `consumesSession: true`, so this
   * implements that; if the intent is the other one, the fix belongs in the
   * policy, not here.
   */
  const sessionValue = input.sessionValue === undefined ? null : round(toMoney(input.sessionValue));
  const releasing =
    input.fromDeferred && sessionValue !== null && sessionValue.greaterThan(fee) ? sessionValue : fee;

  if (releasing.isZero()) return [];

  const forfeited = round(releasing.minus(fee));

  const lines: EntryInput[] = [
    {
      account: input.fromDeferred ? ACCOUNTS.deferredRevenue : ACCOUNTS.receivable,
      debit: releasing,
    },
  ];
  if (!fee.isZero()) lines.push({ account: ACCOUNTS.commission, credit: fee });
  if (!forfeited.isZero()) lines.push({ account: ACCOUNTS.commission, credit: forfeited });

  return buildTransaction({
    txnId: input.txnId,
    refType: "TeachingSession",
    refId: input.sessionId,
    currency: input.currency,
    entryDate: input.entryDate,
    note: input.note,
    lines,
  });
}

/**
 * A one-off class — no package behind it — is delivered.
 *
 * ## Why this is separate from `recordSessionDelivered`
 *
 * That function debits `deferred_revenue`, which is correct for a package: the
 * family prepaid and the liability is released as each session is taught. A
 * one-off has no prepayment and therefore no liability to release, so using it
 * would drive `deferred_revenue` negative — a balance that means "we have
 * delivered more than we ever sold" and is nonsense on a balance sheet.
 *
 * So a delivered one-off debits `receivable`: the family owes us for a class
 * that has now happened.
 *
 * ## Why this is NOT posted automatically
 *
 * `markAttendanceAction` posts earnings only for package sessions, and the
 * reason is not an oversight. `recordPayment` credits `tutor_payable` at the
 * moment a student pays, so a one-off that was paid for has ALREADY credited
 * the tutor. Posting again on delivery would credit them twice and
 * `/admin/payouts` would pay it.
 *
 * And it cannot be decided automatically, because `Payment` carries no
 * `sessionId` or `packageId` — there is no link from a session to the payment
 * that covered it. Guessing would either pay a tutor twice or not at all, and
 * both are silent.
 *
 * So this is driven by an explicit, audited operator action, and the session
 * records that it has been posted so it cannot be posted twice. An operator
 * who knows the class was unpaid can put it in the books; the system refuses
 * to invent the answer.
 */
export function recordOneOffSessionDelivered(input: {
  txnId: string;
  sessionId: string;
  rate: Money | number | string;
  commission: Money | number | string;
  currency?: string;
  entryDate: Date;
  note?: string;
}): EntryDraft[] {
  const rate = round(toMoney(input.rate));
  const commission = round(toMoney(input.commission));
  const tutorShare = round(rate.minus(commission));

  if (rate.isNegative()) throw new LedgerError("A session rate cannot be negative.");
  if (tutorShare.isNegative()) throw new LedgerError("Commission cannot exceed the session rate.");
  if (rate.isZero()) return [];

  const lines: EntryInput[] = [{ account: ACCOUNTS.receivable, debit: rate }];
  if (!commission.isZero()) lines.push({ account: ACCOUNTS.commission, credit: commission });
  if (!tutorShare.isZero()) lines.push({ account: ACCOUNTS.tutorPayable, credit: tutorShare });

  return buildTransaction({
    txnId: input.txnId,
    refType: "TeachingSession",
    refId: input.sessionId,
    currency: input.currency,
    entryDate: input.entryDate,
    note: input.note,
    lines,
  });
}

/** The rows a Decimal column wants, with amounts as fixed-scale strings. */
export function toStoredEntries(entries: readonly EntryDraft[]) {
  return entries.map((entry) => ({
    account: entry.account,
    debit: entry.debit.toFixed(2),
    credit: entry.credit.toFixed(2),
    currency: entry.currency,
    refType: entry.refType,
    refId: entry.refId,
    txnId: entry.txnId,
    note: entry.note ?? null,
    entryDate: entry.entryDate,
  }));
}
