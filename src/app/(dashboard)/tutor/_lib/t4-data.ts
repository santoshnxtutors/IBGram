import { prisma } from "@/lib/db";
import { getServerUser } from "@/lib/auth/server";
import { loadRules } from "@/lib/money/commission-rules";
import { toMoney, type Money } from "@/lib/money/decimal";
import { buildPayout, inPeriod, type PayoutStatement } from "@/lib/money/payout";
import { countForPayout } from "@/lib/student/invoice-payment";
import {
  buildEarningsLedger,
  earningState,
  reconcileWithPayout,
  type EarningsLedger,
  type LedgerRow,
  type LedgerState,
  type TutorEarning,
} from "@/lib/tutor/earnings-ledger";
import { coversLabel } from "@/lib/tutor/class-facts";
import { collectionReliability, earningsHistory, type Billed } from "./t4-history";
import { phase14Ready } from "./phase14";
import { maskUpiId, readKey, readStoredUpi } from "./bank-details";

/**
 * Everything the three T4 surfaces read. Server only — `@/lib/db` carries
 * `import "server-only"`, so a client component may `import type` from this
 * file and must never value-import it.
 *
 * ## The one thing this file exists to get right
 *
 * **The tutor's ledger is built from the same two sources the payout run
 * reads, in the same way.** `src/app/admin/_lib/payout-actions.ts` derives a
 * statement from exactly two things:
 *
 *   1. `Payment` rows with `status: "paid"` and `paidAt` in the period, at the
 *      amounts `countForPayout` gives them (a held capture left out, a payment
 *      that paid a taxed invoice without the tax, a refunded one at what is
 *      left of it);
 *   2. `LedgerEntry` rows with `refType: "TuitionPackage"`, account
 *      `deferred_revenue`, `debit > 0` — one per package session delivered.
 *
 * and nothing else. So this file reads those two, with the same filters, the
 * same `citySlug` resolution, the same `subject` and the same `appliesTo` rung
 * of the commission ladder, and prices them with the same `loadRules()` the
 * admin engine uses. EVERY field of the commission context has to match, not
 * most of them: this file once passed a payment's free-text note as the
 * subject, and a subject-scoped rule then took a different cut here than the
 * statement did. Display text that is not a subject goes in `label`.
 * The ledger then sums to the statement because it is made of the same rows,
 * not because two calculations happened to agree.
 *
 * Two things are deliberately NOT in a tutor's ledger, and both would
 * double-count if they were:
 *
 *   - `refType: "TeachingSession"` deliveries (`recordOneOffSessionDelivered`).
 *     A paid one-off already credited `tutor_payable` through its `Payment`,
 *     which is source 1. The payout run skips them for that reason and so does
 *     this.
 *   - Cancellation fees. `recordCancellationFee` credits `commission` and
 *     nothing to `tutor_payable` — `DEFAULT_POLICY` gives the tutor no share —
 *     so showing one as a tutor earning would promise money no statement pays.
 *
 * ## Decimal only
 *
 * Every amount stays a `Prisma.Decimal` from the database to the JSX. No
 * `Number()`, no `parseFloat`, no `+`. Formatting goes through `formatMoney`
 * in `src/lib/money/decimal.ts`, which is the single sanctioned place a
 * Decimal becomes text.
 */

/** How far back the earnings surface looks. A tutor's own tax year, plus some. */
export const LEDGER_MONTHS = 12;

/**
 * Only `approved` and `paid` statements are ever shown.
 *
 * A `draft` is a figure still being checked, and the existing
 * `/api/tutor/overview` route already excludes them for that reason. Including
 * them here would also make a row read "In payout" on the strength of a number
 * nobody has approved — so a row not covered by an approved statement reads
 * "Pending", which is what it is.
 */
const VISIBLE_PAYOUT_STATUSES = ["approved", "paid"];

export type TutorIdentity = { tutorId: string; displayName: string; currency: string };

export type PayoutSummary = {
  id: string;
  periodStart: Date;
  periodEnd: Date;
  grossAmount: Money;
  commission: Money;
  netAmount: Money;
  currency: string;
  sessionCount: number;
  status: string;
  method: string;
  reference: string | null;
  paidAt: Date | null;
};

export type EarningsView = {
  identity: TutorIdentity;
  ledger: EarningsLedger;
  payouts: PayoutSummary[];
  history: ReturnType<typeof earningsHistory>;
  /** How often what this tutor's students were billed was paid by its due date. */
  reliability: ReturnType<typeof collectionReliability>;
  /** The window the ledger covers, so the page can say so rather than imply "everything". */
  from: Date;
  to: Date;
};

/**
 * What a loader returns when it cannot return data.
 *
 * `not-migrated` is the P2021/P2022 case and is a first-class answer, not an
 * error: a tutor on an environment where a migration has not run should read
 * "this is not switched on yet", never a 500 and never a fake empty state.
 */
export type LoadProblem = { problem: "no-tutor" } | { problem: "not-migrated"; what: string };

export type Loaded<T> = ({ problem?: undefined } & T) | LoadProblem;

export function isProblem<T>(result: Loaded<T>): result is LoadProblem {
  return result.problem !== undefined;
}

/**
 * Prisma's "table does not exist" (P2021) and "column does not exist"
 * (P2022 / SQLSTATE 42703), matched BY CODE.
 *
 * Never by message text: those strings are Prisma's to change at any minor
 * version, and a guard that stops matching turns a missing column back into
 * the 500 it was written to prevent. The recursion follows `cause`, because
 * Prisma wraps the driver error and the SQLSTATE is on the inner one.
 */
export function isMissingSchema(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (code === "P2021" || code === "P2022" || code === "42P01" || code === "42703") return true;
  const cause = (error as { cause?: unknown }).cause;
  return Boolean(cause && cause !== error && isMissingSchema(cause));
}

/**
 * The signed-in tutor, or nothing.
 *
 * The id comes from the SESSION and from nowhere else. No route parameter, no
 * form field and no header chooses whose money is read, which is what makes
 * "a tutor sees only their own rows" a property of this function rather than a
 * rule every caller has to remember.
 */
export async function currentTutor(): Promise<TutorIdentity | null> {
  const user = await getServerUser();
  if (!user || user.accountType !== "tutor") return null;

  const tutor = await prisma.tutor.findFirst({
    where: { userId: user.id, deletedAt: null },
    select: { id: true, displayName: true, currency: true },
  });
  if (!tutor) return null;

  return { tutorId: tutor.id, displayName: tutor.displayName, currency: tutor.currency || "INR" };
}

/**
 * The tutor's city, for the city rung of the commission ladder.
 *
 * `priority` descending then slug ascending — the same ordering
 * `payout-actions.ts` uses. It has to be the same: a rate that depends on
 * which location row the database happened to return first is a rate the
 * statement and the dashboard can disagree about.
 */
async function cityFor(tutorId: string): Promise<string | null> {
  const row = await prisma.tutorLocation.findFirst({
    where: { tutorId, isActive: true },
    orderBy: [{ priority: "desc" }, { citySlug: "asc" }],
    select: { citySlug: true },
  });
  return row?.citySlug ?? null;
}

/**
 * The `TeachingSession` behind a package delivery, from the ledger group id.
 *
 * The admin `markAttendanceAction` writes `txnId: sess_<sessionId>_d_<epoch>`
 * (and `_r_` for a reversal) and the tutor's own marking writes `tsess_…` in
 * the same shape, so the session is recoverable from the entry that credited
 * the tutor. That is the only link there is — `LedgerEntry` has no
 * session column and `TuitionPackage` has no per-session table — and it is
 * what lets a money row carry the student, subject and duration the plan asks
 * for instead of being an anonymous amount.
 *
 * Returns null rather than guessing when the shape does not match: an older
 * entry with a hand-written txnId is a row we show without a duration, not a
 * row we attribute to the wrong class.
 */
export function sessionIdFromTxn(txnId: string): string | null {
  const match = /^t?sess_(.+)_[dr]_\d+$/.exec(txnId);
  return match?.[1] ?? null;
}

/**
 * Which statement covers a row, if any.
 *
 * By period, start inclusive and end exclusive, which is how `buildPayout`
 * decided what to pay for in the first place. Exported so the test can pin the
 * boundary: a row earned at midnight on the 1st belongs to the period that
 * starts then, never to the one that ended then.
 */
export function payoutFor(at: Date, payouts: readonly PayoutSummary[]): PayoutSummary | null {
  return payouts.find((payout) => inPeriod(at, payout.periodStart, payout.periodEnd)) ?? null;
}

/**
 * A row's state, from the statement that covers it.
 *
 * `earningState` without `approved`, deliberately: "approved" on its own would
 * claim somebody has signed the figure off, and until a statement exists nobody
 * has. So an uncovered row is `pending`, a row inside an approved statement is
 * `in-payout`, and a row inside a paid one is `paid`. Delegated rather than
 * mapped here because the copy that used to be here read a failed transfer as
 * "In payout", and only `VISIBLE_PAYOUT_STATUSES` kept that off the screen.
 */
export function stateFor(payout: PayoutSummary | null): LedgerState {
  return earningState({ payoutStatus: payout?.status });
}

type EarningSources = { earnings: TutorEarning[]; currency: string };

/**
 * The two sources, for one window. Both filters match `payout-actions.ts`.
 *
 * Exported because the PAY STRIP has to read it too. It used to query
 * `Payment` on its own, which meant `/tutor` and `/tutor/earnings` answered
 * "what have I earned this month" from different rows: every package session
 * delivered was missing from the strip, and the city rung of the commission
 * ladder was never applied to it. A tutor working an operator-assigned package
 * saw a strip of nothing above a ledger of real lines. One source, one answer.
 */
export async function earningsFor(
  tutorId: string,
  from: Date,
  to: Date,
  fallbackCurrency: string,
): Promise<EarningSources> {
  const citySlug = await cityFor(tutorId);

  const [paid, packages] = await Promise.all([
    prisma.payment.findMany({
      // Not a payment that bought a package: its lessons are the deliveries
      // below, and counting both showed (and paid) every lesson twice.
      where: { tutorId, status: "paid", paidAt: { gte: from, lt: to }, packages: { none: {} } },
      orderBy: [{ paidAt: "asc" }, { id: "asc" }],
      select: { id: true, amount: true, currency: true, customerName: true, studentId: true, paidAt: true, createdAt: true, note: true },
    }),
    // This tutor's packages FIRST. `LedgerEntry` has no tutor column, so the
    // deliveries used to be read for every tutor on the platform in the window
    // — on every /tutor render — and filtered down here afterwards. Keyed by
    // the tutor's own package ids instead, the read is this tutor's rows only
    // and rides the (refType, refId) index.
    prisma.tuitionPackage.findMany({
      where: { tutorId },
      select: { id: true, subject: true, studentId: true, currency: true },
    }),
  ]);
  const byPackage = new Map(packages.map((row) => [row.id, row]));

  const [payments, deliveries] = await Promise.all([
    // At the amounts the payout run pays: a capture held after its invoice
    // closed left out, a payment that paid a taxed invoice without the tax, a
    // refunded one at what is left of it. The run reads through the same function.
    countForPayout(paid),
    packages.length
      ? prisma.ledgerEntry.findMany({
          where: {
            refType: "TuitionPackage",
            refId: { in: packages.map((row) => row.id) },
            account: "deferred_revenue",
            debit: { gt: 0 },
            entryDate: { gte: from, lt: to },
          },
          orderBy: [{ entryDate: "asc" }, { id: "asc" }],
          select: { refId: true, debit: true, entryDate: true, txnId: true, currency: true },
        })
      : [],
  ]);

  const sessionIds = deliveries
    .map((row) => sessionIdFromTxn(row.txnId))
    .filter((id): id is string => id !== null);

  // Scoped by `tutorId` as well as by id: the session ids came out of a txn
  // string, and a string is not an authorisation.
  const sessions = sessionIds.length
    ? await prisma.teachingSession.findMany({
        where: { id: { in: [...new Set(sessionIds)] }, tutorId },
        select: { id: true, subject: true, durationMinutes: true, studentId: true, scheduledAt: true },
      })
    : [];
  const bySession = new Map(sessions.map((row) => [row.id, row]));

  const studentIds = new Set<string>();
  for (const row of payments) if (row.studentId) studentIds.add(row.studentId);
  for (const row of sessions) if (row.studentId) studentIds.add(row.studentId);
  for (const row of deliveries) {
    const studentId = byPackage.get(row.refId)?.studentId;
    if (studentId) studentIds.add(studentId);
  }

  const students = studentIds.size
    ? await prisma.user.findMany({
        where: { id: { in: [...studentIds] } },
        select: { id: true, firstName: true, lastName: true, email: true },
      })
    : [];
  const nameOf = new Map(
    students.map((row) => [row.id, [row.firstName, row.lastName].filter(Boolean).join(" ").trim() || row.email]),
  );

  const earnings: TutorEarning[] = [];

  for (const payment of payments) {
    earnings.push({
      id: payment.id,
      // `paidAt` is non-null by the query's own filter; `createdAt` is a
      // fallback so a narrowing cannot become a crash.
      earnedAt: payment.paidAt ?? payment.createdAt,
      studentId: payment.studentId ?? "",
      studentName: (payment.studentId && nameOf.get(payment.studentId)) || payment.customerName,
      // `Payment` has no subject and no duration: it is a payment, not a
      // class. Null, exactly as `payout-actions.ts` passes for this same row —
      // the note goes in `label`, which is display-only, because a
      // subject-scoped commission rule matches on `subject` and a note reading
      // "Physics" would otherwise price the tutor's copy of the row off a rule
      // the statement never applied.
      subject: null,
      label: payment.note?.trim() || null,
      durationMinutes: 0,
      gross: toMoney(payment.amount),
      citySlug,
      appliesTo: "tuition",
    });
  }

  for (const delivery of deliveries) {
    const pkg = byPackage.get(delivery.refId);
    if (!pkg) continue;

    const sessionId = sessionIdFromTxn(delivery.txnId);
    const session = sessionId ? bySession.get(sessionId) : undefined;
    const studentId = session?.studentId ?? pkg.studentId ?? "";

    earnings.push({
      // The ledger group id, so the row points at the entries that created it
      // rather than at a position in a loop. `buildPayout` uses the same id,
      // which is what lets `reconcileWithPayout` match them line by line.
      id: delivery.txnId,
      earnedAt: delivery.entryDate,
      studentId,
      studentName: (studentId && nameOf.get(studentId)) || "A student",
      // The PACKAGE's subject, which is the one `payout-actions.ts` prices on.
      // The class's own subject is display-only for the same reason the note
      // is: it is not what the statement resolved its rule against, so it
      // cannot be what resolves the tutor's.
      subject: pkg.subject ?? null,
      label: session?.subject ?? null,
      durationMinutes: session?.durationMinutes ?? 0,
      gross: toMoney(delivery.debit),
      // Null, as `payout-actions.ts` passes: a package delivery is priced on
      // the package rung, and its city is not on the entry.
      citySlug: null,
      appliesTo: "package",
      covers: coversLabel({ kind: "package", session, packageSubject: pkg.subject }),
    });
  }

  await annotateFromPhase14(tutorId, earnings);

  const firstDelivery = deliveries[0];
  const currency =
    payments[0]?.currency ??
    (firstDelivery && byPackage.get(firstDelivery.refId)?.currency) ??
    firstDelivery?.currency ??
    fallbackCurrency;

  return { earnings, currency };
}

/**
 * The phase 14 facts on each line, once that migration has run: the class a
 * one-off payment paid for (`Payment.sessionId`), and a late start recorded on
 * the class behind a line (`TeachingSession.lateStartMinutes`). Display-only —
 * neither reaches pricing, so the ledger still sums to the statement.
 *
 * Before the migration this is a no-op rather than a P2022: the lines simply
 * read as they did before.
 */
async function annotateFromPhase14(tutorId: string, earnings: TutorEarning[]): Promise<void> {
  if (earnings.length === 0 || !(await phase14Ready())) return;

  const paymentIds = earnings.filter((row) => row.appliesTo === "tuition").map((row) => row.id);
  const deliverySessionIds = earnings
    .filter((row) => row.appliesTo === "package")
    .map((row) => sessionIdFromTxn(row.id))
    .filter((id): id is string => id !== null);

  try {
    const [payments, sessions] = await Promise.all([
      paymentIds.length
        ? prisma.payment.findMany({
            where: { id: { in: paymentIds }, tutorId, sessionId: { not: null } },
            select: {
              id: true,
              session: { select: { subject: true, scheduledAt: true, lateStartMinutes: true, tutorId: true } },
            },
          })
        : [],
      deliverySessionIds.length
        ? prisma.teachingSession.findMany({
            where: { id: { in: [...new Set(deliverySessionIds)] }, tutorId, lateStartMinutes: { gt: 0 } },
            select: { id: true, lateStartMinutes: true },
          })
        : [],
    ]);
    const paid = new Map(payments.map((row) => [row.id, row.session]));
    const late = new Map(sessions.map((row) => [row.id, row.lateStartMinutes]));

    for (const earning of earnings) {
      if (earning.appliesTo === "tuition") {
        const session = paid.get(earning.id);
        // A payment linked to somebody else's class says nothing about it.
        if (!session || session.tutorId !== tutorId) continue;
        earning.covers = coversLabel({ kind: "payment", session });
        if (session.lateStartMinutes && session.lateStartMinutes > 0) earning.lateStartMinutes = session.lateStartMinutes;
      } else {
        const sessionId = sessionIdFromTxn(earning.id);
        const minutes = sessionId ? late.get(sessionId) : null;
        if (minutes) earning.lateStartMinutes = minutes;
      }
    }
  } catch (caught) {
    if (!isMissingSchema(caught)) throw caught;
  }
}

async function payoutsFor(tutorId: string, take = 36): Promise<PayoutSummary[]> {
  const rows = await prisma.payout.findMany({
    where: { tutorId, status: { in: VISIBLE_PAYOUT_STATUSES } },
    orderBy: [{ periodEnd: "desc" }],
    take,
    select: {
      id: true,
      periodStart: true,
      periodEnd: true,
      grossAmount: true,
      commission: true,
      netAmount: true,
      currency: true,
      sessionCount: true,
      status: true,
      method: true,
      reference: true,
      paidAt: true,
    },
  });

  return rows.map((row) => ({
    ...row,
    grossAmount: toMoney(row.grossAmount),
    commission: toMoney(row.commission),
    netAmount: toMoney(row.netAmount),
  }));
}

/** The window the earnings page covers: whole months, `LEDGER_MONTHS` of them. */
export function ledgerWindow(now: Date): { from: Date; to: Date } {
  const to = new Date(now.getTime());
  to.setUTCHours(23, 59, 59, 999);
  const from = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth() - LEDGER_MONTHS + 1, 1));
  return { from, to };
}

/**
 * The earnings surface: ledger, statements and history, for the signed-in
 * tutor only.
 */
export async function loadEarnings(now = new Date()): Promise<Loaded<EarningsView>> {
  const identity = await currentTutor();
  if (!identity) return { problem: "no-tutor" };

  const { from, to } = ledgerWindow(now);

  try {
    const [{ earnings, currency }, payouts, rules, billed] = await Promise.all([
      earningsFor(identity.tutorId, from, to, identity.currency),
      payoutsFor(identity.tutorId),
      loadRules(),
      billedFor(identity.tutorId, from),
    ]);

    // The state of a row is the state of the statement covering it, so it is
    // resolved before pricing rather than guessed at read time. `byState` then
    // totals the four figures the pay strip shows, from the same rows.
    const ledger = buildEarningsLedger({
      tutorId: identity.tutorId,
      currency,
      rules,
      earnings: earnings.map((earning) => {
        const payout = payoutFor(earning.earnedAt, payouts);
        return { ...earning, state: stateFor(payout), payoutId: payout?.id ?? null };
      }),
    });

    return {
      identity: { ...identity, currency },
      ledger,
      payouts,
      history: earningsHistory(ledger.rows),
      reliability: collectionReliability(billed, now),
      from,
      to,
    };
  } catch (caught) {
    if (isMissingSchema(caught)) return { problem: "not-migrated", what: "Earnings" };
    throw caught;
  }
}

/**
 * What this tutor's students were billed in the window, for the reliability
 * track. Invoices, not payments: a payment carries no due date and an invoice
 * does, and checkout writes a paid invoice for every package, so up-front
 * payments are in here too. Drafts and voids were never owed. Bounded: the
 * ledger window, and the newest 500.
 */
export async function billedFor(tutorId: string, from: Date): Promise<Billed[]> {
  const rows = await prisma.invoice.findMany({
    where: { tutorId, status: { in: ["issued", "paid"] }, issuedAt: { gte: from } },
    orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
    take: 500,
    select: {
      studentId: true,
      dueAt: true,
      paidAt: true,
      student: { select: { firstName: true, lastName: true, email: true } },
    },
  });
  return rows.map((row) => ({
    studentId: row.studentId,
    studentName: row.student
      ? [row.student.firstName, row.student.lastName].filter(Boolean).join(" ").trim() || row.student.email
      : "Student not recorded",
    dueAt: row.dueAt,
    paidAt: row.paidAt,
  }));
}

/**
 * Just the statements — for the payouts list, which has no use for the ledger
 * and should not pay for the five queries that build one.
 */
export async function loadPayoutList(): Promise<Loaded<{ identity: TutorIdentity; payouts: PayoutSummary[] }>> {
  const identity = await currentTutor();
  if (!identity) return { problem: "no-tutor" };

  try {
    return { identity, payouts: await payoutsFor(identity.tutorId) };
  } catch (caught) {
    if (isMissingSchema(caught)) return { problem: "not-migrated", what: "Statements" };
    throw caught;
  }
}

export type StatementView = {
  identity: TutorIdentity;
  payout: PayoutSummary;
  /** The tutor's own rows for that period, priced by the same rules. */
  ledger: EarningsLedger;
  /** Re-derived from those rows, to compare against what was stored. */
  derived: PayoutStatement;
  /**
   * Empty when the statement and the ledger agree.
   *
   * A tutor who adds up their own rows and gets a different number from the
   * one we paid them has caught us being wrong, and saying so on the page
   * beats them finding out by hand. `statementProblems` checks the three stored
   * totals and `reconcileWithPayout` the stored session count.
   */
  problems: string[];
};

/**
 * One statement, by id, FOR THE SIGNED-IN TUTOR.
 *
 * The id comes from the URL, so the query carries `tutorId` as well — a
 * statement belonging to somebody else is not found, and a not-yours is
 * indistinguishable from a not-there.
 */
export async function loadStatement(payoutId: string): Promise<Loaded<StatementView>> {
  const identity = await currentTutor();
  if (!identity) return { problem: "no-tutor" };

  try {
    const [payout] = await payoutsForId(identity.tutorId, payoutId);
    if (!payout) return { problem: "no-tutor" };

    const [{ earnings, currency }, rules] = await Promise.all([
      earningsFor(identity.tutorId, payout.periodStart, payout.periodEnd, payout.currency),
      loadRules(),
    ]);

    const state = stateFor(payout);
    const ledger = buildEarningsLedger({
      tutorId: identity.tutorId,
      currency: payout.currency || currency,
      rules,
      earnings: earnings.map((earning) => ({ ...earning, state, payoutId: payout.id })),
    });

    const derived = buildPayout({
      tutorId: identity.tutorId,
      periodStart: payout.periodStart,
      periodEnd: payout.periodEnd,
      earnings,
      rules,
      currency: payout.currency || currency,
    });

    // The Payout row keeps totals and a session count but not its lines, so the
    // only lines to match are `derived`: these same rows, re-priced. Reconciling
    // against `derived` alone could never fail. The stored count is what it can
    // check, because two sessions swapped for one of the same value leave every
    // total matching. Totals stay derived so that `statementProblems` is the one
    // that reports them, once.
    const problems = [
      ...statementProblems(payout, derived),
      ...reconcileWithPayout(ledger, { ...derived, sessionCount: payout.sessionCount }),
    ];

    return { identity, payout, ledger, derived, problems };
  } catch (caught) {
    if (isMissingSchema(caught)) return { problem: "not-migrated", what: "Statements" };
    throw caught;
  }
}

async function payoutsForId(tutorId: string, payoutId: string): Promise<PayoutSummary[]> {
  const rows = await prisma.payout.findMany({
    where: { id: payoutId, tutorId, status: { in: VISIBLE_PAYOUT_STATUSES } },
    take: 1,
    select: {
      id: true,
      periodStart: true,
      periodEnd: true,
      grossAmount: true,
      commission: true,
      netAmount: true,
      currency: true,
      sessionCount: true,
      status: true,
      method: true,
      reference: true,
      paidAt: true,
    },
  });
  return rows.map((row) => ({
    ...row,
    grossAmount: toMoney(row.grossAmount),
    commission: toMoney(row.commission),
    netAmount: toMoney(row.netAmount),
  }));
}

/**
 * Does the statement we paid match what the rows add up to today?
 *
 * Compared on the three figures the tutor is paid from. Exported so the test
 * can break it: a stored net that no longer equals the sum of its lines is the
 * single most important thing this page can tell somebody.
 */
export function statementProblems(stored: PayoutSummary, derived: PayoutStatement): string[] {
  const problems: string[] = [];
  if (!stored.grossAmount.equals(derived.grossAmount)) {
    problems.push(
      `This statement says gross ${stored.grossAmount.toFixed(2)}; the sessions below add up to ${derived.grossAmount.toFixed(2)}.`,
    );
  }
  if (!stored.commission.equals(derived.commission)) {
    problems.push(
      `This statement says commission ${stored.commission.toFixed(2)}; the rules below produce ${derived.commission.toFixed(2)}.`,
    );
  }
  if (!stored.netAmount.equals(derived.netAmount)) {
    problems.push(
      `This statement paid you ${stored.netAmount.toFixed(2)}; the sessions below add up to ${derived.netAmount.toFixed(2)}.`,
    );
  }
  return problems;
}

/**
 * A self-billing invoice number.
 *
 * DERIVED, not stored. `Invoice` rows of `kind: "payout"` are in the schema
 * but nothing writes one, and inventing a row on first view would mean a write
 * to the books every time a tutor opened a page — which is how an invoice
 * number ends up depending on who looked first.
 *
 * Stable and unique because `Payout.id` is: the same payout always produces
 * the same number, and `@@unique([tutorId, periodStart, periodEnd])` means one
 * period can never produce two.
 */
export function selfBillNumber(payout: { id: string; periodEnd: Date }): string {
  const year = payout.periodEnd.getUTCFullYear();
  return `SB-${year}-${payout.id.slice(-8).toUpperCase()}`;
}

export type PayoutPreferences = {
  method: string;
  /** Null means no minimum: pay whatever is owed. */
  minimum: Money | null;
  /** The UPI id on file, masked ("ab•••@okhdfc"). The id itself never leaves the server. */
  upiMask: string | null;
};

/** The mask of a stored UPI id, plaintext (older rows) or encrypted. */
function upiMaskOf(stored: string | null | undefined): string | null {
  if (!stored?.trim()) return null;
  try {
    const key = stored.startsWith("v1:") ? readKey(process.env.BANK_DETAILS_KEY) : null;
    const upi = readStoredUpi(stored, key);
    return upi ? maskUpiId(upi) : null;
  } catch {
    return "on file";
  }
}

/**
 * The tutor's payout preferences.
 *
 * Deliberately THREE fields. The bank account is not here: T1's
 * `TutorBankAccount` already holds it — the number under AES-256-GCM, a mask
 * and the IFSC in the clear — and `/tutor/settings` collects it. A second form
 * for the same account would be a second place to get it wrong and a
 * plaintext copy beside an encrypted one, which defeats the encryption. This
 * surface renders the mask from `loadBankDetails` and links to where it is
 * edited.
 *
 * There is no `frequency` either. The run is monthly on `PAYOUT_DAY_OF_MONTH`
 * and nothing reads a per-tutor cadence, so a dropdown would be a promise with
 * no mechanism behind it. The page states the real schedule.
 */
export async function loadPreferences(): Promise<Loaded<{ identity: TutorIdentity; preferences: PayoutPreferences }>> {
  const identity = await currentTutor();
  if (!identity) return { problem: "no-tutor" };

  try {
    const row = await prisma.tutor.findUnique({
      where: { id: identity.tutorId },
      select: { payoutMethod: true, payoutMinimum: true, payoutUpiId: true },
    });

    return {
      identity,
      preferences: {
        method: row?.payoutMethod ?? "bank",
        minimum:
          row?.payoutMinimum === null || row?.payoutMinimum === undefined ? null : toMoney(row.payoutMinimum),
        upiMask: upiMaskOf(row?.payoutUpiId),
      },
    };
  } catch (caught) {
    if (isMissingSchema(caught)) return { problem: "not-migrated", what: "Payout preferences" };
    throw caught;
  }
}

export type { EarningsLedger, LedgerRow, LedgerState };
