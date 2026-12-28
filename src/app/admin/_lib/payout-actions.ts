"use server";

import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/db";
import { equals as moneyEquals, formatMoney, toMoney, toStored } from "@/lib/money/decimal";
import { recordPayout, toStoredEntries } from "@/lib/money/ledger";
import {
  buildPayout,
  isPayable,
  toStoredPayout,
  verifyPayout,
  type EarningLine,
  type PayoutStatement,
} from "@/lib/money/payout";

import { BankKeyError, decryptAccountNumber, readKey } from "@/app/(dashboard)/tutor/_lib/bank-details";

import { AccessDeniedError, isMissingTableError, requireCapability, requireConfirmed } from "./access";
import { AuditRequiredError, RevealCapError, mutateAs, recordReveal, revealsRemaining } from "./audit";
import { loadRules } from "./commission-admin";
import {
  approvalBlockers,
  destinationProblem,
  heldAfterRun,
  holdProblem,
  isPayoutMethod,
  loadPayee,
  loadPayeeSecret,
  maskUpi,
  METHOD_LABEL,
  transferHold,
} from "./payout-payee";
import { isPlaceholderStaffId } from "./work";
import { dispatchEvent } from "@/lib/notifications/event";
import { notifyUsers } from "@/lib/notify/user";
import { dispatchEvent } from "@/lib/notifications/event";
import { countForPayout } from "@/lib/student/invoice-payment";

/**
 * Paying tutors.
 *
 * Three writes, each of which can lose real money if it is wrong, so each is
 * guarded by the specific failure it would cause:
 *
 *   1. **The run** must be idempotent. `Payout` carries
 *      `@@unique([tutorId, periodStart, periodEnd])` because a second
 *      statement for the same period IS a second payment, so the run upserts
 *      on that key and refuses to touch a statement that has already been
 *      approved or paid.
 *   2. **Approval** re-derives the statement from the payments and refuses if
 *      `verifyPayout` finds a problem, or if the stored figures no longer match
 *      what the payments add up to. Approving a statement that does not add up
 *      is exactly the failure this phase exists to stop.
 *   3. **Mark paid** writes the ledger entries in the SAME transaction as the
 *      status change, and flips the status with a compare-and-set so two
 *      clicks cannot both succeed. A payout marked paid without its ledger
 *      entries leaves the tutor-payable liability standing forever.
 *
 * No arithmetic happens here. Every figure comes from `src/lib/money`, every
 * amount reaches Prisma as a fixed-scale string, and the only place a Decimal
 * becomes text is `formatMoney` on its way to a screen.
 *
 * Nothing throws: a thrown server action reaches the browser as an opaque
 * digest, and "did my payout approval land?" is not a question an operator
 * should have to answer by reloading.
 */

export type PayoutActionResult = { ok: true; message: string } | { ok: false; error: string };

const PATHS = ["/admin/payouts", "/admin/approvals"] as const;

/** Approval and Mark paid both refuse a statement worth nothing, in these words. */
const NOTHING_TO_PAY = "There is nothing to pay on this statement.";

/**
 * Next signals control flow by throwing an Error carrying a `digest`, and
 * `requireCapability` calls `notFound()`. Read here so a capability refusal
 * becomes a sentence instead of `NEXT_HTTP_ERROR_FALLBACK;404` in the dialog —
 * which is what somebody holding `money.approve` but not `payouts.manage` met
 * when they tried to approve a statement from the queue. Any other digest is a
 * `redirect()` and has to keep travelling.
 */
function describe(caught: unknown): string {
  const digest =
    typeof caught === "object" && caught !== null && typeof (caught as { digest?: unknown }).digest === "string"
      ? (caught as { digest: string }).digest
      : null;
  if (digest) {
    if (!digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")) throw caught;
    return "You do not have access to move money.";
  }
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to move money.";
  }
  if (isMissingTableError(caught)) {
    return "The money tables are not available on this environment yet — the Phase 5 migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

function refresh() {
  for (const path of PATHS) revalidatePath(path);
}

/**
 * A date as typed in a `<input type="date">`, or nothing.
 *
 * `new Date("")` is an Invalid Date that Prisma will happily try to store, so
 * an unparseable value is refused by name rather than written.
 */
function readDate(value: FormDataEntryValue | null, label: string): Date {
  const text = String(value ?? "").trim();
  if (!text) throw new Error(`${label} is required.`);
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) throw new Error(`${label} is not a date.`);
  return date;
}

/* -------------------------------------------------------------------------- */
/* Deriving a statement                                                       */
/* -------------------------------------------------------------------------- */

type PaymentRow = {
  id: string;
  tutorId: string | null;
  amount: unknown;
  currency: string;
  paidAt: Date | null;
  createdAt: Date;
};

/**
 * The earnings a tutor is paid for.
 *
 * Only `paid` payments, and only those whose `paidAt` falls in the period —
 * start inclusive, end exclusive, which is what `inPeriod` enforces too. A
 * pending or failed payment is money we have not received; paying a tutor for
 * it means paying out of our own pocket and then chasing the student.
 *
 * Nor money captured after its invoice closed (orphaned), until staff refund it
 * or count it towards another invoice: it may be going straight back. Nor money
 * refunded or being refunded: a payment counts at what is left once its
 * refunds, settled or in flight, are off, and one refunded in full is not
 * drafted at all. And a payment that settled a taxed invoice counts without the
 * tax, which is the authority's (`countForPayout`, which the tutor's own
 * earnings read too).
 */
async function paidPaymentsIn(periodStart: Date, periodEnd: Date, tutorIds?: string[]): Promise<PaymentRow[]> {
  const rows: PaymentRow[] = await prisma.payment.findMany({
    where: {
      status: "paid",
      paidAt: { gte: periodStart, lt: periodEnd },
      ...(tutorIds ? { tutorId: { in: tutorIds } } : { tutorId: { not: null } }),
      // A payment that bought a package is paid out lesson by lesson, from the
      // deliveries `packageEarningsIn` reads. Counted here too, a checkout plan
      // paid the tutor for every lesson twice.
      packages: { none: {} },
    },
    orderBy: [{ paidAt: "asc" }, { id: "asc" }],
    select: { id: true, tutorId: true, amount: true, currency: true, paidAt: true, createdAt: true },
  });
  return countForPayout(rows);
}

/**
 * Each tutor's city, for the city rung of the commission ladder.
 *
 * A `Payment` row carries no city, so the city a city-scoped rule matches on
 * has to come from the tutor's own locations — and a tutor may have several.
 * Ordered by the `priority` the locations already carry, then by slug, so the
 * answer is the same on every run: a commission rate that depends on which row
 * the database happened to return first is a tutor disputing their statement.
 */
async function citiesFor(tutorIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (tutorIds.length === 0) return out;

  const rows = await prisma.tutorLocation.findMany({
    where: { tutorId: { in: tutorIds }, isActive: true },
    orderBy: [{ priority: "desc" }, { citySlug: "asc" }],
    select: { tutorId: true, citySlug: true },
  });
  for (const row of rows) {
    if (!out.has(row.tutorId)) out.set(row.tutorId, row.citySlug);
  }
  return out;
}

/**
 * Sessions delivered from a prepaid package, in the period.
 *
 * `recordSessionDelivered` credits `tutor_payable` every time one of these is
 * taught, so the tutor IS owed for them — but the payout run read `Payment`
 * rows only, and a package is paid for once, up front, long before the
 * teaching happens. The result was a liability on the ledger that no statement
 * ever discharged: the tutor simply never got paid for package work.
 *
 * Earned at `updatedAt`, because that is when `sessionsUsed` last moved. It is
 * an approximation — a package taught across a period boundary attributes all
 * of its sessions to the later period — and it is stated here rather than left
 * for somebody to infer from a figure. A per-session delivery table would fix
 * it properly and does not exist yet.
 */
/** A package delivery, with the currency its ledger rows were written in. */
type PackageLine = EarningLine & { currency: string };

async function packageEarningsIn(
  periodStart: Date,
  periodEnd: Date,
  tutorIds?: string[],
): Promise<Map<string, PackageLine[]>> {
  const out = new Map<string, PackageLine[]>();

  /**
   * Read from the LEDGER, not from the package row.
   *
   * The first version of this queried `TuitionPackage` on `updatedAt` and
   * emitted one line per `sessionsUsed`. Both halves were wrong:
   *
   *   - `updatedAt` is `@updatedAt`, so ANY write re-dates the row — an
   *     extend, an expire, a transfer. A package touched in December looked
   *     like December teaching.
   *   - `sessionsUsed` is cumulative. A 10-session package with 4 delivered in
   *     November and 2 in December paid 4 in November and then SIX in
   *     December: ten sessions billed for six taught.
   *
   * `recordSessionDelivered` already writes one balanced, dated group per
   * session, and its `deferred_revenue` debit is exactly that session's rate.
   * That is the authoritative record of what was taught and when, so it is
   * what a statement is built from.
   *
   * It also keeps the two sides of the liability consistent: the ledger
   * credited `tutor_payable` at the rate resolved on the delivery date, and
   * `buildPayout` re-resolves at the same `earnedAt`, so the payout discharges
   * exactly what was credited.
   */
  // Asked about named tutors (one statement's re-derivation), read only their
  // packages' entries: `LedgerEntry` has no tutor column, and reading every
  // tutor's deliveries to answer for one is a platform-wide scan per click.
  let scope: string[] | undefined;
  if (tutorIds) {
    const own = await prisma.tuitionPackage.findMany({ where: { tutorId: { in: tutorIds } }, select: { id: true } });
    if (own.length === 0) return out;
    scope = own.map((pkg) => pkg.id);
  }

  const deliveries = await prisma.ledgerEntry.findMany({
    where: {
      refType: "TuitionPackage",
      ...(scope ? { refId: { in: scope } } : {}),
      account: "deferred_revenue",
      debit: { gt: 0 },
      entryDate: { gte: periodStart, lt: periodEnd },
    },
    orderBy: [{ entryDate: "asc" }, { id: "asc" }],
    select: { id: true, refId: true, debit: true, entryDate: true, txnId: true, currency: true },
  });
  if (deliveries.length === 0) return out;

  const packages = await prisma.tuitionPackage.findMany({
    where: {
      id: { in: [...new Set(deliveries.map((row) => row.refId))] },
      ...(tutorIds ? { tutorId: { in: tutorIds } } : { tutorId: { not: null } }),
    },
    select: { id: true, tutorId: true, subject: true },
  });
  const byPackage = new Map(packages.map((pkg) => [pkg.id, pkg]));

  for (const delivery of deliveries) {
    const pkg = byPackage.get(delivery.refId);
    // A package-sale group also carries refType TuitionPackage but credits
    // deferred revenue rather than debiting it, so it cannot appear here; a
    // missing package means the row was filtered out by `tutorIds`.
    if (!pkg?.tutorId) continue;

    const lines = out.get(pkg.tutorId) ?? [];
    lines.push({
      // The ledger group id, so a statement line points at the entry that
      // created it rather than at a position in a loop.
      id: delivery.txnId,
      earnedAt: delivery.entryDate,
      gross: toMoney(delivery.debit),
      citySlug: null,
      subject: pkg.subject,
      // The package rung of the commission ladder, not the tuition one.
      appliesTo: "package",
      currency: delivery.currency,
    });
    out.set(pkg.tutorId, lines);
  }

  return out;
}

function earningsFrom(payments: readonly PaymentRow[], citySlug: string | null): EarningLine[] {
  return payments.map((payment) => ({
    id: payment.id,
    // `paidAt` is non-null by the query's own filter; `createdAt` is a
    // belt-and-braces fallback so a type narrowing cannot become a crash.
    earnedAt: payment.paidAt ?? payment.createdAt,
    gross: toMoney(payment.amount),
    citySlug,
    // `Payment` has no subject column, so a subject-scoped rule cannot match
    // an online payment. Said here rather than left as a silent null.
    subject: null,
    appliesTo: "tuition",
  }));
}

/**
 * The currencies in one tutor's earnings for a period, payments and package
 * deliveries alike (a tutor paid only through packages has no payment rows,
 * and their statement would otherwise default to INR).
 *
 * A statement holds ONE currency and one net figure, so a tutor paid in two
 * currencies in the same period cannot be represented by one row. Summing them
 * would produce a number that is not money in any currency, so the run skips
 * that tutor and says so instead.
 */
function currenciesOf(rows: readonly { currency: string }[]): string[] {
  const codes = rows.map((row) => (row.currency ?? "").trim().toUpperCase()).filter((code) => code !== "");
  return [...new Set(codes)].sort();
}

/** Figures that disagree with the payments they are supposed to summarise. */
function driftProblems(
  stored: { grossAmount: unknown; commission: unknown; netAmount: unknown; currency: string; sessionCount: number },
  derived: PayoutStatement,
): string[] {
  const problems: string[] = [];

  if (!moneyEquals(toMoney(stored.grossAmount), derived.grossAmount)) {
    problems.push(
      `Stored gross ${formatMoney(toMoney(stored.grossAmount), stored.currency)} is no longer what the payments add up to (${formatMoney(derived.grossAmount, derived.currency)}).`,
    );
  }
  if (!moneyEquals(toMoney(stored.commission), derived.commission)) {
    problems.push(
      `Stored commission ${formatMoney(toMoney(stored.commission), stored.currency)} is no longer what the rules produce (${formatMoney(derived.commission, derived.currency)}).`,
    );
  }
  if (!moneyEquals(toMoney(stored.netAmount), derived.netAmount)) {
    problems.push(
      `Stored net ${formatMoney(toMoney(stored.netAmount), stored.currency)} is no longer gross minus commission (${formatMoney(derived.netAmount, derived.currency)}).`,
    );
  }
  if (stored.sessionCount !== derived.sessionCount) {
    problems.push(
      `This statement covers ${stored.sessionCount} session(s) but the period now holds ${derived.sessionCount}.`,
    );
  }
  if (stored.currency.trim().toUpperCase() !== derived.currency.trim().toUpperCase()) {
    problems.push(`Stored in ${stored.currency} but the payments are in ${derived.currency}.`);
  }
  return problems;
}

/**
 * Why the run will not draft this statement, in the words its summary uses,
 * or null. The run and the advice on a drifted draft both ask this, so "run
 * this period again" is said only when the run will redraft it.
 */
function undraftable(statement: PayoutStatement, currencies: readonly string[]): string | null {
  if (currencies.length > 1) return `earnings in ${currencies.join(" and ")} cannot share one statement`;
  return verifyPayout(statement)[0] ?? null;
}

/**
 * Why the run removes this tutor's draft instead of drafting it, or null. A
 * statement that pays nothing is never drafted: the period holds nothing for
 * the tutor any more, or every session in it went to commission (a flat fee at
 * or above the payment, say). Approval and Mark paid would both refuse it.
 */
function removal(statement: PayoutStatement): string | null {
  if (isPayable(statement)) return null;
  return statement.sessionCount === 0
    ? "no paid earnings are left in the period"
    : "nothing is left to pay after commission";
}

/**
 * What staff do about a statement that no longer matches its payments. A run
 * redrafts only drafts, and a payment counts in the period it was paid in, so
 * money that changed under an approved or paid statement (an orphaned capture
 * released, a refund) is in no later statement either. `refused` is why the
 * run will not redraft this one (`undraftable`), when it will not; `removed`,
 * why the run removes it instead (`removal`).
 */
function driftAdvice(status: string, refused: string | null, removed: string | null): string {
  if (status === "draft") {
    if (refused) {
      return `Running this period again will not redraft it: ${refused.replace(/\.$/, "")}. Settle this period with the tutor by hand.`;
    }
    return removed ? `Run this period again to remove it: ${removed}.` : "Run this period again to redraft it before approving it.";
  }
  const sends = status === "approved" ? ", and Mark paid sends the approved figure" : "";
  return `This statement is already ${status}, so running the period again will not change it${sends}. Nothing pays or recovers the difference automatically: settle it with the tutor by hand.`;
}

/** One tutor's statement re-derived as the run would draft it, and why the run would not, if it would not. */
async function deriveFor(payout: {
  tutorId: string;
  periodStart: Date;
  periodEnd: Date;
}): Promise<{ derived: PayoutStatement; refused: string | null }> {
  const [payments, rules, cities, packageLines] = await Promise.all([
    paidPaymentsIn(payout.periodStart, payout.periodEnd, [payout.tutorId]),
    loadRules({ enabledOnly: true }),
    citiesFor([payout.tutorId]),
    // Package teaching is owed too — see packageEarningsIn.
    packageEarningsIn(payout.periodStart, payout.periodEnd, [payout.tutorId]),
  ]);

  const lines = packageLines.get(payout.tutorId) ?? [];
  const currencies = currenciesOf([...payments, ...lines]);
  const derived = buildPayout({
    tutorId: payout.tutorId,
    periodStart: payout.periodStart,
    periodEnd: payout.periodEnd,
    earnings: [...earningsFrom(payments, cities.get(payout.tutorId) ?? null), ...lines],
    rules,
    currency: currencies[0] ?? "INR",
  });
  return { derived, refused: undraftable(derived, currencies) };
}

/* -------------------------------------------------------------------------- */
/* The statement, for a screen                                                */
/* -------------------------------------------------------------------------- */

export type StatementLine = {
  id: string;
  earnedAt: string;
  gross: string;
  commission: string;
  net: string;
  /** "20.00%" or "20.00% + ₹50.00" — how the line was priced. */
  rate: string;
  source: string;
};

export type StatementView =
  | {
      ok: true;
      payoutId: string;
      status: string;
      period: string;
      lines: StatementLine[];
      gross: string;
      commission: string;
      net: string;
      sessionCount: number;
      /** Empty means the statement adds up and matches its payments. */
      problems: string[];
      /** Where it is paid. Masked: the reveal is a separate, logged action. */
      payee: PayeeView;
    }
  | { ok: false; error: string };

export type PayeeView = {
  /** What the tutor chose, in words. */
  method: string;
  /** "Asha Rao · HDFC Bank · ••••1234", or null when none is on file. */
  bank: string | null;
  upi: string | null;
  /** The tutor's hold-until figure, formatted, or null. */
  minimum: string | null;
  /** Why approval refuses besides the arithmetic: no destination, or held. */
  blockers: string[];
  /** Is there anything on file the reveal could show? */
  revealable: boolean;
};

const DAY = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });

/**
 * One tutor's statement, re-derived from the payments rather than read back.
 *
 * The whole point of `buildPayout` returning every line with its rate and rule
 * is that a tutor who disputes a figure can be shown how it was reached, and
 * "the database says so" is not an answer. So this recomputes from the same
 * inputs and reports any disagreement with the stored row as a problem, which
 * is also exactly what approval refuses on.
 */
export async function payoutStatement(payoutId: string): Promise<StatementView> {
  try {
    await requireCapability("money.view");

    const payout = await prisma.payout.findUnique({
      where: { id: payoutId },
      select: {
        id: true,
        tutorId: true,
        periodStart: true,
        periodEnd: true,
        status: true,
        currency: true,
        grossAmount: true,
        commission: true,
        netAmount: true,
        sessionCount: true,
      },
    });
    if (!payout) return { ok: false, error: "That statement no longer exists." };

    const { derived, refused } = await deriveFor(payout);
    const drift = driftProblems(payout, derived);
    const removed = removal(derived);
    // Approval refuses a draft that pays nothing as well, so it is said here first.
    const empty = payout.status === "draft" && removed && drift.length === 0 ? [NOTHING_TO_PAY] : [];
    const problems = [
      ...verifyPayout(derived),
      ...drift,
      ...empty,
      ...(drift.length + empty.length > 0 ? [driftAdvice(payout.status, refused, removed)] : []),
    ];
    const { payee, blockers } = await approvalBlockers(payout);

    return {
      ok: true,
      payee: {
        method: METHOD_LABEL[payee.method],
        bank: payee.bank
          ? [payee.bank.accountName, payee.bank.bankName, payee.bank.accountMask].filter(Boolean).join(" · ")
          : null,
        upi: payee.upiId ? maskUpi(payee.upiId) : null,
        minimum: payee.minimum && !payee.minimum.isZero() ? formatMoney(payee.minimum, payee.currency) : null,
        // A paid statement has nothing left to approve or send.
        blockers: payout.status === "draft" || payout.status === "approved" ? blockers : [],
        revealable: Boolean(payee.bank || payee.upiId),
      },
      payoutId: payout.id,
      status: payout.status,
      period: `${DAY.format(payout.periodStart)} — ${DAY.format(payout.periodEnd)} (end exclusive)`,
      lines: derived.lines.map((line) => ({
        id: line.id,
        earnedAt: DAY.format(line.earnedAt),
        gross: formatMoney(line.gross, derived.currency),
        commission: formatMoney(line.commission, derived.currency),
        net: formatMoney(line.net, derived.currency),
        rate: line.flatFee.isZero()
          ? `${toStored(line.percentage)}%`
          : `${toStored(line.percentage)}% + ${formatMoney(line.flatFee, derived.currency)}`,
        source: line.source,
      })),
      gross: formatMoney(derived.grossAmount, derived.currency),
      commission: formatMoney(derived.commission, derived.currency),
      net: formatMoney(derived.netAmount, derived.currency),
      sessionCount: derived.sessionCount,
      problems,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* The run                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Draft a statement for every tutor who earned in the period.
 *
 * Idempotent by construction: it upserts on the unique key, so running it
 * twice refreshes the drafts rather than creating a second set, and a
 * statement that has already been approved or paid is left exactly as it is.
 * Re-pricing an approved statement under somebody's feet would change what
 * they approved after they approved it.
 */
export async function runPayoutsAction(form: FormData): Promise<PayoutActionResult> {
  try {
    const ctx = await requireCapability("payouts.manage");

    const periodStart = readDate(form.get("periodStart"), "Period start");
    const periodEnd = readDate(form.get("periodEnd"), "Period end");
    if (periodEnd.getTime() <= periodStart.getTime()) {
      return { ok: false, error: "The period must end after it starts. The end date is exclusive." };
    }
    if (periodEnd.getTime() - periodStart.getTime() > 400 * 24 * 60 * 60 * 1000) {
      // A multi-year period is a typo, and the statement it drafts would be
      // approved as though it were a month.
      return { ok: false, error: "A payout period longer than about a year is almost certainly a typo." };
    }

    /**
     * Both sources are fetched BEFORE deciding there is nothing to draft.
     *
     * The early return used to sit here, twenty lines above the package fetch,
     * so a month in which the only work was prepaid package teaching reported
     * "nothing to draft" and nobody was paid — and reported success, so it
     * looked healthy. The union exists precisely for that case.
     *
     * So are the period's statements. A draft that pays nothing now is
     * removed, and none is drafted that would: its tutor has nothing left in
     * the period (its payment refunded, or now held), or every session went to
     * commission. A tutor with nothing to pay gets no statement. Kept, the old
     * figure was there for somebody to approve; zeroed, it was refused on
     * approval for good, and sat in the queue. Approved and paid ones stay as
     * they are.
     */
    const [payments, packageLines, existing] = await Promise.all([
      paidPaymentsIn(periodStart, periodEnd),
      packageEarningsIn(periodStart, periodEnd),
      prisma.payout.findMany({ where: { periodStart, periodEnd }, select: { id: true, tutorId: true, status: true } }),
    ]);
    const drafts = existing.filter((row) => row.status === "draft").map((row) => row.tutorId);

    if (payments.length === 0 && packageLines.size === 0 && drafts.length === 0) {
      return { ok: true, message: "No paid earnings in that period, so there is nothing to draft." };
    }

    const byTutor = new Map<string, PaymentRow[]>();
    for (const payment of payments) {
      if (!payment.tutorId) continue;
      const group = byTutor.get(payment.tutorId) ?? [];
      group.push(payment);
      byTutor.set(payment.tutorId, group);
    }

    // The tutor list is the union of both sources: a tutor who taught only
    // prepaid sessions appears in no payment row. And of the period's drafts.
    const tutorIds = [...new Set([...byTutor.keys(), ...packageLines.keys(), ...drafts])].sort();
    const [rules, cities] = await Promise.all([loadRules({ enabledOnly: true }), citiesFor(tutorIds)]);

    const settled = new Map(existing.map((row) => [row.tutorId, row.status]));
    const statements: PayoutStatement[] = [];
    const skipped: string[] = [];
    // Tutors whose draft pays nothing, removed below: nothing is left in the
    // period, or nothing is left to pay after commission.
    const emptied: string[] = [];
    const nothingToPay: string[] = [];
    // Tutors with no statement yet, whose sessions all went to commission.
    let notDrafted = 0;
    let lockedCount = 0;

    for (const tutorId of tutorIds) {
      const status = settled.get(tutorId);
      if (status && status !== "draft") {
        lockedCount += 1;
        continue;
      }

      // Empty for a tutor whose only work this period was package teaching, and
      // both empty for a draft with nothing left in it.
      const group = byTutor.get(tutorId) ?? [];
      const lines = packageLines.get(tutorId) ?? [];
      const currencies = currenciesOf([...group, ...lines]);
      const statement = buildPayout({
        tutorId,
        periodStart,
        periodEnd,
        earnings: [...earningsFrom(group, cities.get(tutorId) ?? null), ...lines],
        rules,
        currency: currencies[0] ?? "INR",
      });

      // Verified before it is written, not only before it is approved: a draft
      // that does not add up is a draft somebody will try to approve. Nor one
      // sum of two currencies, which is not money in either.
      const refused = undraftable(statement, currencies);
      if (refused) {
        skipped.push(`${tutorId}: ${refused}`);
        continue;
      }

      // Never drafted when it pays nothing (`removal`, which the advice reads
      // too). Only a draft's tutor can have no lines here.
      if (removal(statement)) {
        if (status !== "draft") notDrafted += 1;
        else if (statement.sessionCount === 0) emptied.push(tutorId);
        else nothingToPay.push(tutorId);
        continue;
      }

      statements.push(statement);
    }

    if (statements.length === 0 && emptied.length === 0 && nothingToPay.length === 0) {
      const detail = [
        lockedCount > 0 ? `${lockedCount} already approved or paid` : "",
        notDrafted > 0 ? `${notDrafted} with nothing to pay after commission` : "",
        skipped.length > 0 ? skipped.join("; ") : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return { ok: true, message: `Nothing new to draft${detail ? ` — ${detail}` : "."}` };
    }

    const created = statements.filter((statement) => !settled.has(statement.tutorId)).length;
    const refreshed = statements.length - created;

    const { removed, cleared } = await mutateAs(ctx, {
      action: "payout.run",
      entityType: "Payout",
      metadata: {
        periodStart: periodStart.toISOString(),
        periodEnd: periodEnd.toISOString(),
        created,
        refreshed,
        leftAlone: lockedCount,
        skipped,
        emptied,
        nothingToPay,
        notDrafted,
      },
      // The run writes one row per tutor. The 5s default is tight for a busy
      // month, and a timeout here rolls the whole run back — which is correct
      // but means nobody gets a statement.
      transaction: { timeout: 20_000, maxWait: 10_000 },
      run: async (tx) => {
        // `status` in the WHERE, as below: a statement approved since it was
        // read is never removed. Nothing hangs off a draft: Payout has no
        // child rows, its ledger rows are written by Mark paid, and a tutor's
        // dispute can point only at an approved or paid one. Counted by why.
        const remove = async (tutorIds: string[]) =>
          tutorIds.length === 0
            ? 0
            : (
                await tx.payout.deleteMany({
                  where: { tutorId: { in: tutorIds }, periodStart, periodEnd, status: "draft" },
                })
              ).count;
        const removed = await remove(emptied);
        const cleared = await remove(nothingToPay);

        for (const statement of statements) {
          const stored = toStoredPayout(statement);
          // Only the figures. Status, approver and reference belong to the
          // decisions taken on the row, not to the arithmetic.
          const figures = {
            grossAmount: stored.grossAmount,
            commission: stored.commission,
            netAmount: stored.netAmount,
            currency: stored.currency,
            sessionCount: stored.sessionCount,
          };

          if (settled.has(statement.tutorId)) {
            // The row existed and was a draft when it was read. `status` is in
            // the WHERE rather than trusted from that read: an approval landing
            // in between would otherwise have its figures rewritten after
            // somebody approved them, and mark-paid pays the stored net without
            // re-deriving it. A zero count here means exactly that happened, and
            // leaving the row alone is the correct outcome.
            await tx.payout.updateMany({
              where: {
                tutorId: statement.tutorId,
                periodStart: statement.periodStart,
                periodEnd: statement.periodEnd,
                status: "draft",
              },
              data: figures,
            });
            continue;
          }

          // No row at read time. Upsert on the unique key, so a row created in
          // the meantime is refreshed rather than duplicated — one statement per
          // tutor per period is what stops a second payment.
          await tx.payout.upsert({
            where: {
              tutorId_periodStart_periodEnd: {
                tutorId: statement.tutorId,
                periodStart: statement.periodStart,
                periodEnd: statement.periodEnd,
              },
            },
            create: { ...stored, status: "draft" },
            update: figures,
          });
        }
        return { created, refreshed, removed, cleared };
      },
    });

    refresh();

    // Drafted like everyone else's — the earnings are on the statement — but
    // approval refuses them until the tutor's unpaid total reaches their minimum.
    const held = await heldAfterRun(statements.map((statement) => statement.tutorId));

    const notes = [
      `${created} drafted`,
      refreshed > 0 ? `${refreshed} refreshed` : "",
      removed > 0 ? `${removed} removed: no paid earnings left in the period` : "",
      cleared > 0 ? `${cleared} removed: nothing to pay after commission` : "",
      notDrafted > 0 ? `${notDrafted} not drafted: nothing to pay after commission` : "",
      held > 0 ? `${held} held below the tutor's own payout minimum (carried forward until it is reached)` : "",
      lockedCount > 0 ? `${lockedCount} left alone (already approved or paid)` : "",
      skipped.length > 0 ? `${skipped.length} skipped: ${skipped.join("; ")}` : "",
    ].filter(Boolean);

    return { ok: true, message: `${notes.join(", ")}.` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Approve                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Approve a statement — with a reason, and only if it still adds up.
 *
 * `requireConfirmed` holds the 8-character floor and `mutateAs` writes the
 * reason verbatim onto the audit row, so every approval carries a sentence
 * explaining itself. The re-derivation is the other half: a statement drafted
 * a week ago may no longer match its payments (a refund landed, a rate
 * changed), and approving the stale figure is how a tutor is paid for a
 * session the student got their money back for.
 */
export async function approvePayoutAction(form: FormData): Promise<PayoutActionResult> {
  try {
    const id = String(form.get("id") ?? "");
    const reason = String(form.get("reason") ?? "");
    if (!id) return { ok: false, error: "Which statement?" };

    const ctx = await requireConfirmed("payouts.manage", reason);

    if (isPlaceholderStaffId(ctx.staffId)) {
      // `Payout.approvedById` is a foreign key to StaffMember, and the cutover
      // owner signs in with a synthetic `env:` id that has no row. Writing it
      // fails with raw driver text for the one account holding every
      // capability, so it is refused in words instead.
      return {
        ok: false,
        error: "That sign-in has no staff record yet, so an approval cannot be attributed to it.",
      };
    }

    const payout = await prisma.payout.findUnique({
      where: { id },
      select: {
        id: true,
        tutorId: true,
        periodStart: true,
        periodEnd: true,
        status: true,
        currency: true,
        grossAmount: true,
        commission: true,
        netAmount: true,
        sessionCount: true,
      },
    });
    if (!payout) return { ok: false, error: "That statement no longer exists." };
    if (payout.status === "approved") return { ok: true, message: "Already approved." };
    if (payout.status !== "draft") {
      return { ok: false, error: `A ${payout.status} statement cannot be approved.` };
    }

    const { derived, refused } = await deriveFor(payout);
    const removed = removal(derived);
    const problems = [...verifyPayout(derived), ...driftProblems(payout, derived)];
    if (problems.length > 0) {
      return {
        ok: false,
        error: `This statement does not add up, so it cannot be approved: ${problems.join(" ")} ${driftAdvice(payout.status, refused, removed)}`,
      };
    }
    // Mark paid refuses it, so approved it would stay approved for good, and
    // the run, which leaves approved statements alone, would never draft money
    // released into the period later. The run removes it instead.
    if (removed) return { ok: false, error: `${NOTHING_TO_PAY} ${driftAdvice(payout.status, refused, removed)}` };

    // Somewhere to send it, and not below the tutor's own minimum.
    const { blockers } = await approvalBlockers(payout);
    if (blockers.length > 0) {
      return { ok: false, error: `This statement cannot be approved yet: ${blockers.join(" ")}` };
    }

    const now = new Date();
    await mutateAs(ctx, {
      action: "payout.approve",
      entityType: "Payout",
      entityId: id,
      reason,
      before: { status: payout.status },
      after: { status: "approved" },
      metadata: { net: toStored(derived.netAmount), sessionCount: derived.sessionCount },
      run: async (tx) => {
        // Compare-and-set: two reviewers clicking at once must not both
        // succeed, and a status read a moment ago is not a lock.
        const changed = await tx.payout.updateMany({
          where: { id, status: "draft" },
          data: { status: "approved", approvedById: ctx.staffId, approvedAt: now },
        });
        if (changed.count !== 1) {
          throw new Error("Somebody else changed this statement a moment ago. Reload and look again.");
        }
        return changed;
      },
    });

    const payee = await prisma.tutor.findUnique({
      where: { id: payout.tutorId },
      select: { userId: true },
    });
    if (payee?.userId) {
      await dispatchEvent({
        type: "payout.initiated",
        subjectType: "Payout",
        subjectId: id,
        payload: { userIds: [payee.userId], net: toStored(derived.netAmount), currency: derived.currency },
      });
    }

    refresh();
    return {
      ok: true,
      message: `Approved ${formatMoney(derived.netAmount, derived.currency)} across ${derived.sessionCount} session(s).`,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Mark paid                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Record that the money has actually left — with the bank's own reference.
 *
 * The reference is mandatory because it is the only thing that lets this row
 * be reconciled against a bank statement later; "paid" with no reference is a
 * claim nobody can check. The ledger entries are written in the SAME
 * transaction, so a payout cannot be marked paid while the tutor-payable
 * liability it settles stays on the books.
 */
export async function markPayoutPaidAction(form: FormData): Promise<PayoutActionResult> {
  try {
    const id = String(form.get("id") ?? "");
    const reason = String(form.get("reason") ?? "");
    const reference = String(form.get("reference") ?? "").trim();
    // Empty means "as the tutor asked", resolved from their preference below.
    const chosen = String(form.get("method") ?? "").trim();
    if (!id) return { ok: false, error: "Which statement?" };
    if (reference.length < 4) {
      return {
        ok: false,
        error: "Enter the bank or UPI reference for the transfer — without it this payout cannot be reconciled.",
      };
    }
    if (chosen && !isPayoutMethod(chosen)) return { ok: false, error: "Choose bank, UPI or manual." };

    const ctx = await requireConfirmed("payouts.manage", reason);

    const payout = await prisma.payout.findUnique({
      where: { id },
      select: { id: true, status: true, netAmount: true, currency: true, reference: true, tutorId: true },
    });
    if (!payout) return { ok: false, error: "That statement no longer exists." };
    if (payout.status === "paid") {
      return { ok: false, error: `Already paid under reference ${payout.reference ?? "—"}.` };
    }
    if (payout.status !== "approved") {
      return { ok: false, error: "Approve the statement before marking it paid." };
    }

    const net = toMoney(payout.netAmount);
    if (net.isZero() || net.isNegative()) {
      // `recordPayout` refuses a zero entry, and rightly: a ledger row for
      // nothing records nothing. Caught here so the operator gets a sentence.
      return { ok: false, error: NOTHING_TO_PAY };
    }

    // Paid where the tutor said, unless staff declare otherwise — and never to
    // a destination that is not on file.
    const payee = await loadPayee(payout.tutorId);
    const method = isPayoutMethod(chosen) ? chosen : payee.method;
    const destination = destinationProblem(method, payee);
    if (destination) return { ok: false, error: destination };
    const held = await transferHold(payee, payout, reference);
    if (held) return { ok: false, error: held };
    // Passed the minimum only together with others: say they share this transfer.
    const together =
      payee.minimum && holdProblem(payee, payout.currency, net)
        ? " This one is below the tutor's minimum on its own: record their other approved statements under the same reference, as one transfer."
        : "";

    const now = new Date();
    await mutateAs(ctx, {
      action: "payout.paid",
      entityType: "Payout",
      entityId: id,
      reason,
      before: { status: payout.status, reference: payout.reference },
      after: { status: "paid", reference },
      metadata: { net: toStored(net), method, reference },
      run: async (tx) => {
        const changed = await tx.payout.updateMany({
          where: { id, status: "approved" },
          data: { status: "paid", paidAt: now, reference, method },
        });
        if (changed.count !== 1) {
          // Rolls back the ledger entries too, which is the point of doing
          // both in one transaction: a double-click cannot double-post.
          throw new Error("This statement is no longer awaiting payment. Reload and look again.");
        }

        await tx.ledgerEntry.createMany({
          data: toStoredEntries(
            recordPayout({
              txnId: `payout:${id}`,
              payoutId: id,
              netAmount: net,
              currency: payout.currency,
              entryDate: now,
              note: `Payout to tutor ${payout.tutorId} — ${method} ${reference}`,
            }),
          ),
        });

        return changed;
      },
    });

    // After the commit; `notifyUsers` never throws, and a lookup failure must
    // not turn a recorded payment into an error the operator retries.
    const tutor = await Promise.resolve()
      .then(() => prisma.tutor.findUnique({ where: { id: payout.tutorId }, select: { userId: true } }))
      .catch(() => null);
    const told = await notifyUsers(
      {
        kind: "payout.paid",
        title: `Payout sent — ${formatMoney(net, payout.currency)}`,
        body: `Reference ${reference}. Allow a working day for it to reach your account.`,
        href: "/tutor/payouts",
        priority: "normal",
        subjectType: "Payout",
        subjectId: id,
      },
      [tutor?.userId],
    );
    // The notification matrix's `payout.paid` rules. Never throws; not raised
    // without the tutor's account, which is what bounds a `tutor` audience.
    if (tutor?.userId) {
      await dispatchEvent({
        type: "payout.paid",
        subjectType: "Payout",
        subjectId: id,
        payload: {
          userIds: [tutor.userId],
          // Told above, so a rule's in-app row would be the same notice twice.
          notifiedUserIds: told.error ? [] : [tutor.userId],
          amount: toStored(net),
          currency: payout.currency,
          reference,
        },
      });
    }

    refresh();
    return { ok: true, message: `Marked paid — ${formatMoney(net, payout.currency)}, reference ${reference}.${together}` };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/* -------------------------------------------------------------------------- */
/* Reveal where to send it                                                    */
/* -------------------------------------------------------------------------- */

export type PayeeRevealResult =
  | {
      ok: true;
      accountName: string | null;
      accountNumber: string | null;
      ifsc: string | null;
      bankName: string | null;
      upiId: string | null;
      remaining: number;
    }
  | { ok: false; error: string };

/**
 * The full account number, IFSC and UPI id behind one statement, for the
 * person about to make the transfer.
 *
 * `payouts.manage` with a written reason, capped per person per day, and
 * logged BEFORE anything is decrypted — so a reveal that is logged but not
 * shown is possible, and one shown but not logged is not. The statement id is
 * the only input: the tutor is whoever that statement pays, never an id from
 * the browser.
 */
export async function revealPayeeAction(form: FormData): Promise<PayeeRevealResult> {
  const id = String(form.get("id") ?? "");
  const reason = String(form.get("reason") ?? "").trim();
  if (!id) return { ok: false, error: "Which statement?" };

  try {
    await requireConfirmed("payouts.manage", reason);

    const payout = await prisma.payout.findUnique({ where: { id }, select: { tutorId: true } });
    if (!payout) return { ok: false, error: "That statement no longer exists." };

    const { bank, upiId } = await loadPayeeSecret(payout.tutorId);
    if (!bank && !upiId) {
      return { ok: false, error: "The tutor has no bank account or UPI id on file, so there is nothing to reveal." };
    }

    await recordReveal({ subjectType: "tutor", subjectId: payout.tutorId, field: "payoutDestination", reason });

    let accountNumber: string | null = null;
    if (bank) {
      try {
        accountNumber = decryptAccountNumber(bank.secret, readKey(process.env.BANK_DETAILS_KEY));
      } catch (caught) {
        // No key, a malformed key, or a ciphertext that fails GCM's check —
        // pure crypto, nothing else can throw here. Never a guessed number.
        const why =
          caught instanceof BankKeyError
            ? caught.message.replace(/\.$/, "")
            : "the stored number does not decrypt with this server's BANK_DETAILS_KEY";
        return { ok: false, error: `The account number cannot be shown: ${why}. The reveal was logged; nothing was shown.` };
      }
    }

    return {
      ok: true,
      accountName: bank?.accountName ?? null,
      accountNumber,
      ifsc: bank?.ifsc ?? null,
      bankName: bank?.bankName ?? null,
      upiId,
      remaining: await revealsRemaining(),
    };
  } catch (caught) {
    if (caught instanceof RevealCapError) {
      return { ok: false, error: `${caught.message} The cap resets 24 hours after each reveal.` };
    }
    return { ok: false, error: describe(caught) };
  }
}
