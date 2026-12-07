import { add, round, toMoney, zero, type Money } from "./decimal";

/**
 * Finance insights. Pure, like the rest of `src/lib/money`.
 *
 * Nothing here queries. The caller hands over shaped rows and gets back
 * figures that can be re-derived from those rows by hand — which is the whole
 * requirement, because somebody plans hiring against these numbers. A revenue
 * figure nobody can reconstruct is worse than no revenue figure: it still gets
 * quoted in a meeting.
 *
 * Two rules run through every function:
 *
 *   1. **Decimal only.** Every amount is a `Prisma.Decimal` via `toMoney`. The
 *      ratios are plain numbers, but the amounts they divide are not: in
 *      IEEE-754 a sum of rupees drifts by fractions of a paisa per row, and the
 *      drift is invisible until a total disagrees with a bank statement.
 *   2. **Null, never zero, where there is nothing to divide.** `0 / 0` renders
 *      as "NaN%" and this console has shipped that. Worse, a hard `0` is a
 *      performance claim — "we collect nothing" — where the truth is "nothing
 *      was issued". Those are different sentences and the UI must be able to
 *      tell them apart, so the absence is typed.
 *
 * Every metric states its definition in a comment above it. An undefined
 * metric is worse than none, because two people read it two ways and only
 * find out when they disagree about a hire.
 */

/**
 * The business runs on IST, so a month boundary is an IST boundary.
 *
 * Without this, a session delivered at 02:00 IST on the 1st lands in the
 * previous month under UTC and the monthly series is quietly wrong at both
 * ends of every month.
 */
export const REPORTING_TIME_ZONE = "Asia/Kolkata";

const MONTH_KEY_FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: REPORTING_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
});

const MONTH_LABEL_FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: REPORTING_TIME_ZONE,
  year: "numeric",
  month: "short",
});

/**
 * "2026-11". Built from parts rather than by slicing a formatted string,
 * because the part order of a locale is not something to bet a sort key on.
 */
export function monthKey(date: Date): string {
  const parts = MONTH_KEY_FORMAT.formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value ?? "0000";
  const month = parts.find((part) => part.type === "month")?.value ?? "00";
  return `${year}-${month}`;
}

/** "Nov 2026" — for a column header, never for a sort. */
export function monthLabel(date: Date): string {
  return MONTH_LABEL_FORMAT.format(date);
}

/**
 * A share, as a number between 0 and 1, or null when the denominator is zero.
 *
 * The division happens in Decimal and only the *ratio* becomes a number. A
 * ratio is not money — it is never summed, never stored and never paid out —
 * so a float is safe here in a way it never is one line earlier.
 */
export function ratioOf(numerator: Money, denominator: Money): number | null {
  if (denominator.isZero()) return null;
  return numerator.dividedBy(denominator).toNumber();
}

/* -------------------------------------------------------------------------- */
/* Revenue by city / subject / tutor / source                                 */
/* -------------------------------------------------------------------------- */

/**
 * **Revenue** — the sum of `Payment.amount` over rows whose status is `paid`.
 *
 * Not "orders placed" and not "invoiced": money that actually arrived. A
 * pending row is a hope and a failed row is nothing; both are reported
 * separately by `abandonedCheckouts` so neither inflates this.
 *
 * The facets are NOT all columns on Payment, and that matters:
 *
 *   - `tutor` is on the row (`tutorId`/`tutorName`).
 *   - `subject` only exists where a `TuitionPackage` was linked to the payment.
 *   - `city` only exists where the payment names a tutor who has a location.
 *   - `source` is the gateway instrument, because nothing links a Payment to
 *     the Lead it came from. Acquisition source lives on the funnel instead.
 *
 * So a facet is partial by construction, and `coverage` is what says by how
 * much. The caller must show it: a breakdown presented as complete when a
 * third of the money has no city is how a city gets closed.
 */
export type RevenueRow = {
  amount: Money | number | string;
  city?: string | null;
  subject?: string | null;
  /** A display label. Two tutors with the same name are separated by `tutorId`. */
  tutor?: string | null;
  tutorId?: string | null;
  source?: string | null;
};

export const REVENUE_FACETS = ["city", "subject", "tutor", "source"] as const;
export type RevenueFacet = (typeof REVENUE_FACETS)[number];

/** What an unattributable row is called. It is a real group, never hidden. */
export const NOT_RECORDED = "Not recorded";

export type RevenueGroup = {
  /** Stable key. For tutors this is the id, so two same-named tutors stay apart. */
  key: string;
  label: string;
  amount: Money;
  count: number;
  /** This group's share of `total`, 0–1. Null only when nothing was paid. */
  share: number | null;
};

export type RevenueBreakdown = {
  facet: RevenueFacet;
  /** Ordered by amount, descending. ALWAYS sums to `total`. */
  groups: RevenueGroup[];
  /** Every row, attributed or not. */
  total: Money;
  /** Rows that carried a value for this facet. */
  attributed: Money;
  unattributed: Money;
  rows: number;
  unattributedRows: number;
  /** `attributed / total`, 0–1. Null when nothing was paid. */
  coverage: number | null;
};

/**
 * Group paid revenue by one facet.
 *
 * The unattributed rows are kept as a `NOT_RECORDED` group rather than
 * dropped, so the groups always add up to the total and the table is
 * checkable by eye. `coverage` then lets the page say in words how partial the
 * grouping is, instead of the reader having to spot the odd row out.
 */
export function groupRevenue(
  rows: readonly RevenueRow[],
  facet: RevenueFacet,
): RevenueBreakdown {
  // A Map, not an object: these keys are database values, and a city called
  // "__proto__" would reach Object.prototype through a plain lookup.
  const groups = new Map<string, { label: string; amount: Money; count: number }>();
  let total = zero();
  let attributed = zero();
  let unattributedRows = 0;

  for (const row of rows) {
    const amount = round(toMoney(row.amount));
    total = add(total, amount);

    const raw = row[facet];
    const value = typeof raw === "string" && raw.trim() ? raw.trim() : null;
    // Tutors group by id so a shared display name is two rows, not one merged
    // row that under-reports both of them.
    const key =
      value === null
        ? NOT_RECORDED
        : facet === "tutor" && typeof row.tutorId === "string" && row.tutorId
          ? row.tutorId
          : value;

    if (value === null) unattributedRows += 1;
    else attributed = add(attributed, amount);

    const existing = groups.get(key);
    groups.set(key, {
      label: existing?.label ?? value ?? NOT_RECORDED,
      amount: add(existing?.amount ?? zero(), amount),
      count: (existing?.count ?? 0) + 1,
    });
  }

  const rounded = round(total);

  return {
    facet,
    groups: [...groups.entries()]
      .map(([key, group]) => ({
        key,
        label: group.label,
        amount: round(group.amount),
        count: group.count,
        share: ratioOf(group.amount, rounded),
      }))
      .sort((a, b) => b.amount.comparedTo(a.amount) || a.label.localeCompare(b.label)),
    total: rounded,
    attributed: round(attributed),
    unattributed: round(total.minus(attributed)),
    rows: rows.length,
    unattributedRows,
    coverage: ratioOf(attributed, rounded),
  };
}

/* -------------------------------------------------------------------------- */
/* Collection rate                                                            */
/* -------------------------------------------------------------------------- */

export type InvoiceRow = {
  status: string;
  amount: Money | number | string;
  tax?: Money | number | string | null;
  dueAt?: Date | null;
};

/**
 * What counts as "issued".
 *
 * A `draft` invoice has not been put in front of anybody, so counting it as
 * issued would make the collection rate fall every time somebody starts
 * typing one. A `void` invoice was withdrawn — it is not money we failed to
 * collect, and leaving it in the denominator punishes the correction.
 */
export const ISSUED_INVOICE_STATUSES = ["issued", "paid"] as const;
const ISSUED_SET = new Set<string>(ISSUED_INVOICE_STATUSES);

export type Collection = {
  /** Gross: `amount + tax`, because that is what the payer was asked for. */
  issued: Money;
  collected: Money;
  outstanding: Money;
  issuedCount: number;
  paidCount: number;
  /**
   * **Collection rate** — collected over issued, by value.
   *
   * Null when nothing was issued. Zero there would read as "we collect
   * nothing", which is a claim about performance rather than an absence of
   * data, and it is the claim somebody screenshots.
   */
  rate: number | null;
};

/** The gross of one invoice: net plus tax. */
function invoiceGross(row: InvoiceRow): Money {
  return round(add(toMoney(row.amount), toMoney(row.tax ?? 0)));
}

export function collectionRate(rows: readonly InvoiceRow[]): Collection {
  let issued = zero();
  let collected = zero();
  let issuedCount = 0;
  let paidCount = 0;

  for (const row of rows) {
    if (!ISSUED_SET.has(row.status)) continue;
    const gross = invoiceGross(row);
    issued = add(issued, gross);
    issuedCount += 1;
    if (row.status === "paid") {
      collected = add(collected, gross);
      paidCount += 1;
    }
  }

  return {
    issued: round(issued),
    collected: round(collected),
    outstanding: round(issued.minus(collected)),
    issuedCount,
    paidCount,
    rate: ratioOf(collected, round(issued)),
  };
}

/* -------------------------------------------------------------------------- */
/* Ageing                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * **Ageing** — unpaid invoices by how far past `dueAt` they are.
 *
 * Only `issued` invoices age. A draft is not owed, a paid one is settled and a
 * void one was withdrawn; ageing any of them would report debt that does not
 * exist.
 *
 * The edges are a decision, so here they are, and they are inclusive on both
 * sides: a bucket boundary that belongs to neither bucket loses the invoice
 * sitting exactly on it.
 *
 *   current   — not yet due (0 or fewer days past)
 *   1-30      — 1 to 30 days past due
 *   31-60     — 31 to 60
 *   61-90     — 61 to 90
 *   90+       — 91 or more
 *   undated   — issued with no `dueAt` at all
 *
 * The sixth bucket is the one the spec does not name, and it exists because
 * `Invoice.dueAt` is nullable. An undated invoice is not "current" — nothing
 * is known about when it falls due — and filing it under current is how a
 * year-old debt reads as fresh.
 */
export const AGEING_KEYS = ["current", "1-30", "31-60", "61-90", "90+", "undated"] as const;
export type AgeingKey = (typeof AGEING_KEYS)[number];

export const AGEING_LABELS: Record<AgeingKey, string> = {
  current: "Current",
  "1-30": "1–30 days",
  "31-60": "31–60 days",
  "61-90": "61–90 days",
  "90+": "90+ days",
  undated: "No due date",
};

const DAY_MS = 86_400_000;

/**
 * Whole days a due date is in the past. Negative means it has not fallen due.
 *
 * A day count, not an amount, so plain arithmetic is correct here — and
 * `Math.floor` is deliberate: an invoice 30.9 days overdue is in the 1–30
 * bucket, because it has not yet completed a 31st day.
 */
export function daysPastDue(dueAt: Date, now: Date): number {
  return Math.floor((now.getTime() - dueAt.getTime()) / DAY_MS);
}

export function ageingBucket(dueAt: Date | null | undefined, now: Date): AgeingKey {
  if (!dueAt || Number.isNaN(dueAt.getTime())) return "undated";
  const days = daysPastDue(dueAt, now);
  if (days <= 0) return "current";
  if (days <= 30) return "1-30";
  if (days <= 60) return "31-60";
  if (days <= 90) return "61-90";
  return "90+";
}

export type AgeingRow = { key: AgeingKey; label: string; amount: Money; count: number };

export type Ageing = {
  /** Always all six buckets, in order, so an empty bucket is visibly empty. */
  buckets: AgeingRow[];
  /** Everything unpaid, including `current` and `undated`. */
  total: Money;
  /** Past due only — the figure somebody chases. */
  overdue: Money;
  overdueCount: number;
};

export function ageInvoices(rows: readonly InvoiceRow[], now: Date = new Date()): Ageing {
  const totals = new Map<AgeingKey, { amount: Money; count: number }>(
    AGEING_KEYS.map((key) => [key, { amount: zero(), count: 0 }]),
  );
  let total = zero();
  let overdue = zero();
  let overdueCount = 0;

  for (const row of rows) {
    if (row.status !== "issued") continue;
    const gross = invoiceGross(row);
    const key = ageingBucket(row.dueAt ?? null, now);
    const bucket = totals.get(key)!;
    bucket.amount = add(bucket.amount, gross);
    bucket.count += 1;
    total = add(total, gross);
    if (key !== "current" && key !== "undated") {
      overdue = add(overdue, gross);
      overdueCount += 1;
    }
  }

  return {
    buckets: AGEING_KEYS.map((key) => ({
      key,
      label: AGEING_LABELS[key],
      amount: round(totals.get(key)!.amount),
      count: totals.get(key)!.count,
    })),
    total: round(total),
    overdue: round(overdue),
    overdueCount,
  };
}

/* -------------------------------------------------------------------------- */
/* Refund rate                                                                */
/* -------------------------------------------------------------------------- */

export type RefundRow = { status: string; amount: Money | number | string };

/**
 * Only a settled refund is money that left.
 *
 * A `requested` or `approved` refund is an intention, and `failed` means the
 * money never moved. Counting either would overstate the rate, and the rate is
 * read as a quality signal.
 */
export const SETTLED_REFUND_STATUS = "settled";

export type RefundSummary = {
  refunded: Money;
  /** The paid revenue it is measured against. */
  paid: Money;
  settledCount: number;
  /** Refunds raised but not yet settled — surfaced, not silently dropped. */
  inFlightCount: number;
  inFlight: Money;
  /**
   * **Refund rate** — settled refund value over paid revenue, BY VALUE.
   *
   * By value and not by count on purpose: one ₹80,000 refund matters more than
   * five ₹500 ones, and a count-based rate says the opposite.
   *
   * Null when no revenue was taken.
   */
  rate: number | null;
};

export function refundRate(
  paidRevenue: Money | number | string,
  rows: readonly RefundRow[],
): RefundSummary {
  const paid = round(toMoney(paidRevenue));
  let refunded = zero();
  let inFlight = zero();
  let settledCount = 0;
  let inFlightCount = 0;

  for (const row of rows) {
    const amount = round(toMoney(row.amount));
    if (row.status === SETTLED_REFUND_STATUS) {
      refunded = add(refunded, amount);
      settledCount += 1;
    } else if (row.status !== "declined" && row.status !== "failed") {
      inFlight = add(inFlight, amount);
      inFlightCount += 1;
    }
  }

  return {
    refunded: round(refunded),
    paid,
    settledCount,
    inFlightCount,
    inFlight: round(inFlight),
    rate: ratioOf(refunded, paid),
  };
}

/* -------------------------------------------------------------------------- */
/* Lifetime value                                                             */
/* -------------------------------------------------------------------------- */

export type StudentPaymentRow = {
  studentId: string | null;
  amount: Money | number | string;
};

export type Ltv = {
  /** Distinct students with at least one attributed paid row. */
  students: number;
  attributed: Money;
  /**
   * **LTV** — attributed revenue divided by the number of distinct students.
   *
   * Null when no payment could be attributed to a student. Zero would say
   * "each student is worth nothing", which is a different and much stronger
   * claim than "we cannot tell yet".
   */
  average: Money | null;
  /**
   * Paid rows with a null `studentId`.
   *
   * `Payment` identified its payer by a name and an email STRING until Phase
   * 5, so historic rows cannot be attributed with confidence and a guessed
   * link is worse than a null. They are excluded from the average and
   * reported here, because an LTV computed over a subset without saying so
   * silently understates — and it understates by exactly the amount of
   * business that happened before the foreign key existed.
   */
  excludedRows: number;
  excludedAmount: Money;
};

export function lifetimeValue(rows: readonly StudentPaymentRow[]): Ltv {
  const perStudent = new Map<string, Money>();
  let attributed = zero();
  let excludedAmount = zero();
  let excludedRows = 0;

  for (const row of rows) {
    const amount = round(toMoney(row.amount));
    const id = typeof row.studentId === "string" && row.studentId.trim() ? row.studentId : null;
    if (id === null) {
      excludedRows += 1;
      excludedAmount = add(excludedAmount, amount);
      continue;
    }
    perStudent.set(id, add(perStudent.get(id) ?? zero(), amount));
    attributed = add(attributed, amount);
  }

  const students = perStudent.size;

  return {
    students,
    attributed: round(attributed),
    // Divided in Decimal and rounded once, not summed as floats and divided:
    // the average is still money and still ends up in a plan.
    average: students > 0 ? round(attributed.dividedBy(students)) : null,
    excludedRows,
    excludedAmount: round(excludedAmount),
  };
}

/* -------------------------------------------------------------------------- */
/* Abandoned checkouts                                                        */
/* -------------------------------------------------------------------------- */

export type CheckoutRow = { status: string; amount: Money | number | string };

export type Abandoned = {
  /** Still open at the gateway. Some of these may yet complete. */
  pending: { count: number; value: Money };
  /** The gateway said no. These will not complete. */
  failed: { count: number; value: Money };
  count: number;
  value: Money;
  attempts: number;
  /**
   * Abandoned attempts over all attempts, by COUNT.
   *
   * By count here and by value for refunds, deliberately: an abandoned
   * checkout is a funnel event — somebody tried and did not finish — and the
   * value attached to it was never real money. Null with no attempts.
   */
  rate: number | null;
};

/**
 * **Abandoned checkout** — a `Payment` row that never reached `paid`.
 *
 * Split by status rather than merged, because "still open" and "declined" need
 * different work: one is worth a nudge, the other is a gateway or card
 * problem. A single "abandoned" figure hides which.
 */
export function abandonedCheckouts(rows: readonly CheckoutRow[]): Abandoned {
  let pendingValue = zero();
  let failedValue = zero();
  let pendingCount = 0;
  let failedCount = 0;

  for (const row of rows) {
    if (row.status === "paid") continue;
    const amount = round(toMoney(row.amount));
    if (row.status === "failed") {
      failedValue = add(failedValue, amount);
      failedCount += 1;
    } else {
      pendingValue = add(pendingValue, amount);
      pendingCount += 1;
    }
  }

  const count = pendingCount + failedCount;

  return {
    pending: { count: pendingCount, value: round(pendingValue) },
    failed: { count: failedCount, value: round(failedValue) },
    count,
    value: round(add(pendingValue, failedValue)),
    attempts: rows.length,
    rate: rows.length > 0 ? count / rows.length : null,
  };
}

/* -------------------------------------------------------------------------- */
/* MRR from packages                                                          */
/* -------------------------------------------------------------------------- */

export type LedgerEntryRow = {
  entryDate: Date;
  account: string;
  debit: Money | number | string;
  credit: Money | number | string;
  refType: string;
};

/** The account a package sale parks in until the teaching happens. */
export const DEFERRED_REVENUE_ACCOUNT = "deferred_revenue";
const PACKAGE_REF_TYPE = "TuitionPackage";

export type RecognisedMonth = {
  /** "2026-11", sortable. */
  month: string;
  label: string;
  amount: Money;
  /** One `deferred_revenue` debit is posted per session delivered. */
  sessions: number;
};

export type PackageRevenue = {
  /** Newest month first, so `months[0]` is the latest recognised month. */
  months: RecognisedMonth[];
  /** Everything recognised across the whole series. */
  recognised: Money;
  sessions: number;
  /** Package value taken in: credits to deferred revenue. */
  sold: Money;
  /**
   * Sold minus recognised — teaching that has been paid for and not delivered.
   *
   * The check on the MRR figure: if this is negative, more has been recognised
   * than was ever sold, which means a delivery was posted against a package
   * that was never booked.
   */
  deferredBalance: Money;
};

/**
 * **MRR from packages** — revenue RECOGNISED in a month, not revenue sold.
 *
 * This is the one most likely to be got wrong, so here is exactly what it
 * reads. `ledger.recordPackageSale` credits `deferred_revenue` on the day the
 * package is bought; `ledger.recordSessionDelivered` debits it by
 * `ratePerSession` each time a session is actually taught. So:
 *
 *   recognised in month M = Σ debits to `deferred_revenue`
 *                           with refType `TuitionPackage`
 *                           and an `entryDate` in M (IST)
 *
 * which is `ratePerSession × sessions delivered in M`, derived from the rows
 * that recorded the delivery rather than from a counter.
 *
 * Booking the full package value on the day it sold would overstate that month
 * and leave nothing to book in the months the teaching is spread across — a
 * ten-session package sold in March would show as a brilliant March and three
 * dead months after it. A package is a liability until taught.
 *
 * `TuitionPackage.sessionsUsed` is deliberately NOT used: it is a running
 * counter with no dates on it, so it cannot say which month a session fell in.
 */
export function packageRevenue(entries: readonly LedgerEntryRow[]): PackageRevenue {
  const months = new Map<string, { label: string; amount: Money; sessions: number }>();
  let recognised = zero();
  let sessions = 0;
  let sold = zero();

  for (const entry of entries) {
    if (entry.account !== DEFERRED_REVENUE_ACCOUNT) continue;
    if (entry.refType !== PACKAGE_REF_TYPE) continue;

    const credit = round(toMoney(entry.credit));
    if (!credit.isZero()) sold = add(sold, credit);

    const debit = round(toMoney(entry.debit));
    if (debit.isZero()) continue;

    const key = monthKey(entry.entryDate);
    const existing = months.get(key);
    months.set(key, {
      label: existing?.label ?? monthLabel(entry.entryDate),
      amount: add(existing?.amount ?? zero(), debit),
      // One debit line per delivery, so the row count IS the session count.
      // If a correction ever posts a partial debit this over-counts, which is
      // why the amount is summed independently rather than derived from it.
      sessions: (existing?.sessions ?? 0) + 1,
    });
    recognised = add(recognised, debit);
    sessions += 1;
  }

  return {
    months: [...months.entries()]
      .map(([month, row]) => ({
        month,
        label: row.label,
        amount: round(row.amount),
        sessions: row.sessions,
      }))
      .sort((a, b) => b.month.localeCompare(a.month)),
    recognised: round(recognised),
    sessions,
    sold: round(sold),
    deferredBalance: round(sold.minus(recognised)),
  };
}

/** Recognised revenue for one month, or null when that month has no rows. */
export function recognisedIn(revenue: PackageRevenue, month: string): Money | null {
  return revenue.months.find((row) => row.month === month)?.amount ?? null;
}
