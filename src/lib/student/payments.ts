import "server-only";

import { Prisma } from "@prisma/client";

import { columnReady } from "@/lib/admin/schema-ready";
import { prisma } from "@/lib/db";
import { toMinorUnits, toMoney, toStored, type Money } from "@/lib/money/decimal";
import { invoiceTotal } from "@/lib/packages/invoice";
import { minorUnitFactor } from "@/lib/payment-options";
import {
  childSwitcher,
  membershipState,
  PARENT_SCOPES,
  parentCanSee,
  parentScope,
  type FamilyRow,
  type ParentScopeKey,
} from "@/lib/student/family";

/**
 * What a student can see about their own money (studentplan.md §5, S0 shape /
 * S5 features).
 *
 * Gap G3 said this join did not exist — "`Payment` has no FK to a `User`".
 * It does now: Phase 5 added `Payment.studentId`, `TuitionPackage.studentId`
 * and `Invoice.studentId`, all nullable. So this reads real rows, and the
 * nullability is why every query here filters on an id rather than on a name
 * or an email: the old text match silently missed anybody who typed their
 * address differently at checkout, and showing one student another's invoice
 * is the single worst bug this page could have.
 *
 * ## Why every amount leaves here as a string
 *
 * Prisma returns `Decimal`, which is not serialisable across the server/client
 * boundary and loses precision the moment anything calls `Number()` on it.
 * These are rupee figures a parent reconciles against a bank statement, so
 * they are converted once, here, with `toString()` — not parsed, not rounded,
 * and never re-parsed downstream. `Money` renders a string as given.
 *
 * ## Why a missing table is not an error
 *
 * Phase 5's migration may not have run on a given environment. A gate reading
 * an unmigrated table throws P2021 and 500s the whole page — and this page is
 * one a parent opens when they are already worried about a payment. So the
 * loader catches P2021/P2022 **by code only** (never by message, which is
 * localised and not a contract) and reports `migrated: false`, which the page
 * renders as "not switched on yet" rather than as "you have paid nothing".
 */

export type StudentPackage = {
  id: string;
  subject: string;
  /**
   * Who the package is with. Null only when the tutor row is gone — the
   * relation is `SetNull` — and then the card says nothing rather than a
   * placeholder name. On the admin-assignment lane `subject` is often null
   * too, which made "Tuition" with no tutor a card nobody could place.
   */
  tutorName: string | null;
  /** For the link to the tutor's public page, `/tutor/<slug>/`. */
  tutorSlug: string | null;
  sessionsTotal: number;
  sessionsUsed: number;
  ratePerSession: string;
  currency: string;
  status: string;
  expiresAt: Date | null;
};

export type StudentInvoice = {
  id: string;
  number: string;
  kind: string;
  /** The package it bills, when one is linked. */
  packageId: string | null;
  /** Net of tax. */
  amount: string;
  tax: string;
  /** Net plus tax, from `invoiceTotal`: what the family owes, and the figure the lists show. */
  total: string;
  currency: string;
  status: string;
  issuedAt: Date;
  dueAt: Date | null;
  paidAt: Date | null;
  /** The tutor the invoice is for, when it names one. */
  tutorName: string | null;
};

export type StudentPaymentRow = {
  id: string;
  orderId: string;
  amount: string;
  currency: string;
  status: string;
  method: string | null;
  note: string | null;
  tutorName: string | null;
  paidAt: Date | null;
  createdAt: Date;
  /**
   * Whose lessons this bought, when that is not this account — a parent's
   * payment for a child. Null on the account's own payments.
   */
  paidFor: string | null;
  /** What it bought, in words: the package, or the one class (phase14 `sessionId`). */
  bought?: string | null;
  /** The newest refund on this payment, whoever raised it. */
  refund?: RefundState | null;
  /** Where the row's button goes, when not the gateway receipt page (a Resources order: its invoice). */
  href?: string | null;
  actionLabel?: string | null;
};

/**
 * Paid IBGram Resources orders as payment-history rows, each pointing at its
 * invoice. A separate table from `Payment` (Resources never touch the
 * tuition webhook or tutor ledger), merged here so the family sees one
 * history. A missing table reads as no orders.
 */
async function resourceRows(studentId: string): Promise<StudentPaymentRow[]> {
  const orders = await prisma.resOrder
    .findMany({
      where: { userId: studentId, status: "paid" },
      orderBy: { paidAt: "desc" },
      take: 50,
      select: {
        id: true,
        gatewayOrderId: true,
        amount: true,
        currency: true,
        paidAt: true,
        createdAt: true,
        product: { select: { title: true } },
        invoices: { select: { id: true }, take: 1 },
      },
    })
    .catch((error: unknown) => {
      if (isMissingSchema(error)) return [];
      throw error;
    });
  return orders.map((order) => ({
    id: `res_${order.id}`,
    orderId: order.gatewayOrderId,
    amount: order.amount.toString(),
    currency: order.currency,
    status: "paid",
    method: null,
    note: null,
    tutorName: null,
    paidAt: order.paidAt,
    createdAt: order.createdAt,
    paidFor: null,
    bought: `IBGram Resources: ${order.product.title.split(":")[0]}`,
    refund: null,
    href: order.invoices[0] ? `/student/payments/invoices/${order.invoices[0].id}/` : "/student/resources/",
    actionLabel: order.invoices[0] ? "Invoice" : "Open",
  }));
}

/** `Refund.status` as the family reads it, plus the bits the page words it from. */
export type RefundState = {
  status: string;
  /** "student" when the family asked; "staff" when the team raised it. */
  source: string;
  amount: string;
  currency: string;
  declineReason: string | null;
};

/** The words for a refund's state. One table, read by every money surface. */
export const REFUND_WORDS: Record<string, string> = {
  requested: "Refund requested — waiting for approval",
  approved: "Refund approved — being sent",
  processing: "Refund being sent",
  settled: "Refunded",
  declined: "Refund declined",
  failed: "Refund failed — the team is retrying",
};

/**
 * The newest refund per payment. `source` is phase14's column, so it is only
 * selected once that column exists; before then every refund is the team's.
 */
export async function refundsFor(paymentIds: readonly string[]): Promise<Map<string, RefundState>> {
  const out = new Map<string, RefundState>();
  if (paymentIds.length === 0) return out;
  try {
    const withSource = await columnReady("Refund", "source");
    const rows = await prisma.refund.findMany({
      where: { paymentId: { in: [...paymentIds] } },
      orderBy: { createdAt: "desc" },
      select: {
        paymentId: true,
        status: true,
        amount: true,
        currency: true,
        declineReason: true,
        ...(withSource ? { source: true } : {}),
      },
    });
    for (const row of rows) {
      if (out.has(row.paymentId)) continue;
      out.set(row.paymentId, {
        status: row.status,
        source: (row as { source?: string }).source ?? "staff",
        amount: row.amount.toString(),
        currency: row.currency,
        declineReason: row.declineReason,
      });
    }
  } catch (error) {
    // A refund state is a detail on the row; a read that fails must not take
    // the whole money page down with it.
    if (!isMissingSchema(error)) console.error("[student/payments] could not read refunds:", error);
  }
  return out;
}

/** The one class each payment bought, where phase14's `Payment.sessionId` says. */
async function classesBought(paymentIds: readonly string[]): Promise<Map<string, string>> {
  if (paymentIds.length === 0 || !(await columnReady("Payment", "sessionId"))) return new Map();
  const rows = await prisma.payment
    .findMany({
      where: { id: { in: [...paymentIds] }, sessionId: { not: null } },
      select: { id: true, session: { select: { subject: true, scheduledAt: true } } },
    })
    .catch(() => []);
  return new Map(
    rows.flatMap((row) =>
      row.session ? [[row.id, `${row.session.subject}, ${row.session.scheduledAt.toISOString().slice(0, 10)}`] as const] : [],
    ),
  );
}

export type StudentMoney = {
  migrated: boolean;
  packages: StudentPackage[];
  invoices: StudentInvoice[];
  payments: StudentPaymentRow[];
  /** Sessions left across every active package. */
  sessionsLeft: number;
  /** Invoices issued and not yet paid. */
  outstanding: number;
};

const EMPTY: StudentMoney = {
  migrated: false,
  packages: [],
  invoices: [],
  payments: [],
  sessionsLeft: 0,
  outstanding: 0,
};

/**
 * True for "this table or column does not exist", and nothing else.
 *
 * Matched on the code, never the message. `P2021` is the table, `P2022` the
 * column; the raw Postgres codes come through on `$queryRaw` paths. Anything
 * else — a connection failure, a constraint, a timeout — must keep throwing,
 * because silently rendering an empty page for a database that is merely DOWN
 * tells a parent they have no invoices.
 */
export function isMissingSchema(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2021" || error.code === "P2022") return true;
  }
  const code = (error as { code?: unknown } | null)?.code;
  return code === "42P01" || code === "42703";
}

export async function loadStudentMoney(studentId: string): Promise<StudentMoney> {
  if (!studentId) return EMPTY;

  try {
    const [packages, invoices, payments, resources] = await Promise.all([
      prisma.tuitionPackage.findMany({
        where: { studentId },
        orderBy: [{ status: "asc" }, { createdAt: "desc" }],
        take: 20,
        select: {
          id: true,
          subject: true,
          sessionsTotal: true,
          sessionsUsed: true,
          ratePerSession: true,
          currency: true,
          status: true,
          expiresAt: true,
          tutor: { select: { displayName: true, slug: true } },
        },
      }),
      prisma.invoice.findMany({
        // A draft is an internal state. Showing one to a student means showing
        // them a demand nobody has decided to make yet.
        where: { studentId, status: { not: "draft" } },
        orderBy: { issuedAt: "desc" },
        take: 50,
        select: {
          id: true,
          number: true,
          kind: true,
          packageId: true,
          amount: true,
          tax: true,
          currency: true,
          status: true,
          issuedAt: true,
          dueAt: true,
          paidAt: true,
          tutor: { select: { displayName: true } },
        },
      }),
      prisma.payment.findMany({
        /**
         * What was bought for this account, AND what this account paid for
         * somebody else. A parent renewing a child's package is written as
         * the child's `studentId` (whose lessons) and the parent's
         * `payerUserId` (whose card), so a read on `studentId` alone told the
         * parent "Nothing has been charged to this account" about money that
         * had left it. Packages and invoices above stay on `studentId`: they
         * are the child's, and counting them here would put the child's
         * sessions in the parent's "Sessions left".
         */
        where: { OR: [{ studentId }, { payerUserId: studentId }] },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: {
          id: true,
          orderId: true,
          amount: true,
          currency: true,
          status: true,
          paymentMethod: true,
          note: true,
          tutorName: true,
          paidAt: true,
          createdAt: true,
          studentId: true,
          student: { select: { firstName: true, lastName: true } },
          packages: { take: 1, select: { subject: true, sessionsTotal: true } },
        },
      }),
      resourceRows(studentId),
    ]);

    const paymentIds = payments.map((row) => row.id);
    const [refunds, single] = await Promise.all([refundsFor(paymentIds), classesBought(paymentIds)]);

    const shapedPackages: StudentPackage[] = packages.map((row) => ({
      id: row.id,
      subject: row.subject ?? "Tuition",
      tutorName: row.tutor?.displayName ?? null,
      tutorSlug: row.tutor?.slug ?? null,
      sessionsTotal: row.sessionsTotal,
      sessionsUsed: row.sessionsUsed,
      ratePerSession: row.ratePerSession.toString(),
      currency: row.currency,
      status: row.status,
      expiresAt: row.expiresAt,
    }));

    return {
      migrated: true,
      packages: shapedPackages,
      invoices: invoices.map((row) => ({
        id: row.id,
        number: row.number,
        kind: row.kind,
        packageId: row.packageId,
        amount: row.amount.toString(),
        tax: row.tax.toString(),
        total: toStored(invoiceTotal(row.amount, row.tax)),
        currency: row.currency,
        status: row.status,
        issuedAt: row.issuedAt,
        dueAt: row.dueAt,
        paidAt: row.paidAt,
        tutorName: row.tutor?.displayName ?? null,
      })),
      payments: [
        ...payments.map((row): StudentPaymentRow => ({
        id: row.id,
        orderId: row.orderId,
        amount: row.amount.toString(),
        currency: row.currency,
        status: row.status,
        method: row.paymentMethod,
        note: row.note,
        tutorName: row.tutorName,
        paidAt: row.paidAt,
        createdAt: row.createdAt,
        // A beneficiary erased since keeps the row and loses the name, which
        // still has to read as somebody else's lessons, not this account's.
        paidFor:
          row.studentId === studentId
            ? null
            : [row.student?.firstName, row.student?.lastName].filter(Boolean).join(" ").trim() || "another account",
        bought:
          single.get(row.id) ??
          (row.packages?.[0]
            ? `${row.packages[0].subject ?? "Tuition"} · ${row.packages[0].sessionsTotal} ${row.packages[0].sessionsTotal === 1 ? "lesson" : "lessons"}`
            : null),
        refund: refunds.get(row.id) ?? null,
      })),
        ...resources,
      ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
      /**
       * Clamped at each package, not at the end.
       *
       * `sessionsUsed` is incremented as sessions are delivered and is never
       * decremented, so a correction can leave it above `sessionsTotal`. A
       * single `total - used` across the set would let one over-consumed
       * package cancel out another's genuine remaining sessions, and tell a
       * student they have none left when they have four.
       */
      sessionsLeft: shapedPackages
        .filter((row) => row.status === "active")
        .reduce((sum, row) => sum + Math.max(0, row.sessionsTotal - row.sessionsUsed), 0),
      outstanding: invoices.filter((row) => row.status === "issued").length,
    };
  } catch (error) {
    if (isMissingSchema(error)) return EMPTY;
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* S5 — what the WRITES need that the read above does not carry               */
/* -------------------------------------------------------------------------- */

/**
 * A package with the two fields a refund quote needs and the read above does
 * not select: `startsAt`, which the refund window counts from, and the tutor,
 * which a renewal order has to name on the `Payment` row.
 *
 * A second export rather than four more columns on `loadStudentMoney`'s
 * select: that function is the reference shape S0 built every other phase's
 * loader from, and widening it to serve this page's buttons would make every
 * student page pay for a query only this one reads.
 *
 * `ratePerSession` leaves here as a string for the same reason every other
 * amount does — see the header. It is handed straight to `packageQuote`,
 * which takes a string and keeps it in Decimal from there to the paise.
 */
export type StudentPackageTerms = {
  id: string;
  subject: string;
  tutorId: string | null;
  tutorName: string | null;
  sessionsTotal: number;
  sessionsUsed: number;
  ratePerSession: string;
  currency: string;
  status: string;
  startsAt: Date;
  paymentId: string | null;
};

/**
 * A refund already asked for, so the page can say so instead of offering the
 * button twice.
 *
 * It is a support thread (`Thread.contextType = "TuitionPackage"`), not a
 * `Refund` row, and that is not a shortcut: `Refund.requestedById` is a
 * foreign key to `StaffMember`, so a student literally cannot be the
 * requester of one. The written record a student CAN own is the thread the
 * schema already documents for this exact use — "what this thread is about,
 * when it is about a record: ... ("TuitionPackage", id)".
 */
export type StudentRefundRequest = {
  packageId: string;
  threadId: string;
  requestedAt: Date;
  /** When operations first replied. Null means nobody has yet. */
  answeredAt: Date | null;
  closed: boolean;
  /** The `Refund` row on the package's payment, once one exists. */
  refund?: RefundState | null;
};

export type StudentPackageTermsResult = {
  migrated: boolean;
  packages: StudentPackageTerms[];
  requests: StudentRefundRequest[];
  /**
   * False when `Thread` is not migrated here, so a refund request has nowhere
   * to be written.
   *
   * Reported rather than discovered on submit: a *Send refund request* button
   * that can only fail is worse than no button, because the student presses
   * it, reads an error, and reaches for the phone — which is the one thing
   * this feature exists to stop. With this false the page says to message the
   * team instead, which works today.
   */
  refundDeskReady: boolean;
  /**
   * The instant these rows were read, in epoch milliseconds.
   *
   * The clock comes from here rather than from the page for two reasons. The
   * honest one: a refund window judged against the same instant the package
   * was read cannot disagree with the row it is judging, whereas a second
   * `Date.now()` taken during render is a different moment. The practical
   * one: `react-hooks/purity` forbids calling `Date.now()` in a component at
   * all, and it is right to — a clock read during render is a clock that
   * changes when the component happens to re-render.
   */
  now: number;
};

const noTerms = (): StudentPackageTermsResult => ({
  migrated: false,
  packages: [],
  requests: [],
  refundDeskReady: false,
  now: Date.now(),
});

export async function loadStudentPackageTerms(
  studentId: string,
  packageId?: string,
): Promise<StudentPackageTermsResult> {
  if (!studentId) return noTerms();

  try {
    const rows = await prisma.tuitionPackage.findMany({
      where: { studentId, ...(packageId ? { id: packageId } : {}) },
      orderBy: { startsAt: "desc" },
      take: packageId ? 1 : 20,
      select: {
        id: true,
        subject: true,
        tutorId: true,
        sessionsTotal: true,
        sessionsUsed: true,
        ratePerSession: true,
        currency: true,
        status: true,
        startsAt: true,
        paymentId: true,
        tutor: { select: { displayName: true } },
      },
    });

    const packages: StudentPackageTerms[] = rows.map((row) => ({
      id: row.id,
      subject: row.subject ?? "Tuition",
      tutorId: row.tutorId,
      tutorName: row.tutor?.displayName ?? null,
      sessionsTotal: row.sessionsTotal,
      sessionsUsed: row.sessionsUsed,
      ratePerSession: row.ratePerSession.toString(),
      currency: row.currency,
      status: row.status,
      startsAt: row.startsAt,
      paymentId: row.paymentId,
    }));

    /**
     * The support threads and the `Refund` rows both hang off the packages and
     * not off each other, so the two are read together. The thread read keeps
     * its own catch, so a missing table there cannot reject the pair.
     *
     * `Thread` is Phase 7's table and may not be migrated where `TuitionPackage`
     * is. If it is missing, the right outcome is a page that shows the packages
     * and no request state — not a page that reports the whole of Payments as
     * not switched on because a messaging table is behind.
     */
    let refundDeskReady = true;
    const [requests, refunds] = await Promise.all([
      packages.length
        ? prisma.thread
            .findMany({
              where: {
                kind: "support",
                contextType: "TuitionPackage",
                contextId: { in: packages.map((row) => row.id) },
                participants: { some: { userId: studentId, leftAt: null } },
              },
              /**
               * Active first, then earliest — the same tie-break
               * `supportThreadFor` documents and the same one
               * `requestPackageRefund` posts into, so the state this page shows
               * and the thread the button writes to are always the same row.
               * ("active" sorts before "closed", which is why one clause does
               * both.)
               */
              orderBy: [{ status: "asc" }, { createdAt: "asc" }],
              select: { id: true, contextId: true, createdAt: true, firstStaffReplyAt: true, status: true },
            })
            .catch((error: unknown) => {
              if (!isMissingSchema(error)) throw error;
              refundDeskReady = false;
              return [];
            })
        : [],
      // The Refund row on each package's payment: the approval queue's record,
      // and the state the family is actually waiting on.
      refundsFor(packages.flatMap((row) => (row.paymentId ? [row.paymentId] : []))),
    ]);

    // One request per package: the first row for each id wins, which the sort
    // above has already made the right one.
    const byPackage = new Map<string, StudentRefundRequest>();
    for (const row of requests) {
      if (!row.contextId || byPackage.has(row.contextId)) continue;
      byPackage.set(row.contextId, {
        packageId: row.contextId,
        threadId: row.id,
        requestedAt: row.createdAt,
        answeredAt: row.firstStaffReplyAt,
        closed: row.status === "closed",
      });
    }

    for (const pkg of packages) {
      const refund = pkg.paymentId ? refunds.get(pkg.paymentId) : undefined;
      if (!refund) continue;
      const held = byPackage.get(pkg.id);
      byPackage.set(pkg.id, {
        packageId: pkg.id,
        threadId: held?.threadId ?? "",
        requestedAt: held?.requestedAt ?? pkg.startsAt,
        answeredAt: held?.answeredAt ?? null,
        closed: held?.closed ?? false,
        refund,
      });
    }

    return {
      migrated: true,
      packages,
      requests: [...byPackage.values()],
      refundDeskReady,
      now: Date.now(),
    };
  } catch (error) {
    if (isMissingSchema(error)) return noTerms();
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* S5 — one invoice, as a document                                            */
/* -------------------------------------------------------------------------- */

/**
 * One invoice, carrying exactly what the printable view prints.
 *
 * ## Why `Invoice.pdfUrl` is gone rather than filled
 *
 * studentplan.md S5 asks for "numbered, downloadable PDFs". The column that
 * was supposed to hold one is written by nothing in this repo — there is no
 * pdfkit, no puppeteer and no rendering service in `package.json` — so the
 * list's `row.pdfUrl ? <a download> : "PDF on request"` was a Download button
 * that could never appear for anybody. The document is now this row, rendered
 * and printed: the browser already has a typeset-to-PDF engine, which is the
 * same reasoning the tutor statements were built on, and it needs no column.
 *
 * ## Why `total` is computed here
 *
 * `invoiceTotal` is the one place net and tax are summed. A second `+` in a
 * template is how a list and a document start disagreeing by a rupee, and the
 * figure on a document somebody files has to be the figure in the list.
 */
export type StudentInvoiceDocument = {
  id: string;
  number: string;
  status: string;
  /** With `packageId`, what `payableOnline` needs. */
  kind: string;
  packageId: string | null;
  /** Net of tax. A string, for the reason the header gives. */
  amount: string;
  tax: string;
  /** Net plus tax, added once, in `invoiceTotal`. */
  total: string;
  currency: string;
  issuedAt: Date;
  dueAt: Date | null;
  paidAt: Date | null;
  /** What the money bought, in a line a parent can read. */
  lineLabel: string;
  tutorName: string | null;
  /** The gateway order this settled against, to quote when querying it. */
  orderId: string | null;
};

/**
 * `"not-migrated"` and `"not-found"` are separated because they are different
 * sentences. A missing table means "not switched on yet" and the invoice may
 * well exist; a missing row means this student has no such invoice, which is a
 * 404. Collapsing them would tell a parent their receipt does not exist
 * because a migration is behind.
 */
export type StudentInvoiceResult =
  | { ok: true; invoice: StudentInvoiceDocument }
  | { ok: false; reason: "not-found" | "not-migrated" };

/**
 * What this invoice was for.
 *
 * The package is preferred over `kind` because "8 sessions · Mathematics AA HL"
 * is what the student remembers buying, where "package charge" is what the
 * schema calls it. `notes` is appended rather than replacing either: it is the
 * line an operator typed for this specific invoice, and it is already shown to
 * customers on the console's own printable invoice.
 */
function lineLabelFor(row: {
  kind: string;
  notes: string | null;
  package: { subject: string | null; sessionsTotal: number } | null;
}): string {
  // A Resources invoice carries its own line: "IBGram Resources: <title> · 1 year access".
  if (row.kind === "resource") return row.notes ?? "IBGram Resources";
  const what = row.package
    ? [`${row.package.sessionsTotal} ${row.package.sessionsTotal === 1 ? "session" : "sessions"}`, row.package.subject]
        .filter(Boolean)
        .join(" · ")
    : `${row.kind} charge`;
  return row.notes ? `${what} — ${row.notes}` : what;
}

export async function loadStudentInvoice(
  studentId: string,
  invoiceId: string,
): Promise<StudentInvoiceResult> {
  if (!studentId || !invoiceId) return { ok: false, reason: "not-found" };

  try {
    const row = await prisma.invoice.findFirst({
      /**
       * `studentId` is in the WHERE, not checked after the read.
       *
       * It is the only thing standing between a guessed id and another
       * family's invoice, and a post-read `if` is a check somebody can delete
       * while refactoring without the query failing. The draft exclusion is
       * the list's rule repeated for the same reason it exists there — a draft
       * is a demand nobody has decided to make yet — and without it this route
       * would be the way around the list.
       */
      where: { id: invoiceId, studentId, status: { not: "draft" } },
      select: {
        id: true,
        number: true,
        kind: true,
        packageId: true,
        status: true,
        amount: true,
        tax: true,
        currency: true,
        issuedAt: true,
        dueAt: true,
        paidAt: true,
        notes: true,
        package: { select: { subject: true, sessionsTotal: true } },
        tutor: { select: { displayName: true } },
        payment: { select: { orderId: true } },
        resOrder: { select: { gatewayOrderId: true } },
      },
    });

    if (!row) return { ok: false, reason: "not-found" };

    return {
      ok: true,
      invoice: {
        id: row.id,
        number: row.number,
        status: row.status,
        kind: row.kind,
        packageId: row.packageId,
        amount: row.amount.toString(),
        tax: row.tax.toString(),
        total: toStored(invoiceTotal(row.amount, row.tax)),
        currency: row.currency,
        issuedAt: row.issuedAt,
        dueAt: row.dueAt,
        paidAt: row.paidAt,
        lineLabel: lineLabelFor(row),
        tutorName: row.tutor?.displayName ?? null,
        orderId: row.payment?.orderId ?? row.resOrder?.gatewayOrderId ?? null,
      },
    };
  } catch (error) {
    if (isMissingSchema(error)) return { ok: false, reason: "not-migrated" };
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* S5 — which invoices can be paid online                                     */
/* -------------------------------------------------------------------------- */

export type OnlinePayRefusal = "closed" | "package" | "tax" | "nothing";

type PayableFields = {
  status: string;
  kind: string;
  packageId: string | null;
  amount: Money | string;
  tax: Money | string;
  currency: string;
};

/**
 * Why an invoice cannot be paid online from the dashboard, or null when it
 * can. One rule for both sides: `startInvoicePayment` refuses on it, and the
 * pages show Pay now only where `payableOnline` is true, so nobody is offered
 * a button that can only refuse them.
 */
export function onlinePayRefusal(invoice: PayableFields): OnlinePayRefusal | null {
  if (invoice.status !== "issued") return "closed";
  // The package sale already booked that cash, and the tutor is paid per
  // lesson from it, so a card payment would book it and pay the tutor twice.
  // The kind as well as the link: the console can raise a package invoice
  // with no package attached.
  if (invoice.packageId || invoice.kind === "package") return "package";
  // ponytail: refused until the owner decides (afterdeployment.md section 13).
  // Settling a taxed invoice moves its tax to ACCOUNTS.tax (`taxOut`) and
  // `payoutAmounts` counts its payment without the tax, but only once the
  // invoice is marked paid: a capture whose settle has not run yet still counts
  // in full. Count it net from the order's invoice before lifting this.
  if (!toMoney(invoice.tax).isZero()) return "tax";
  try {
    // Throws on a total of zero or less, or one that rounds to nothing in this currency.
    toMinorUnits(invoiceTotal(invoice.amount, invoice.tax), minorUnitFactor(invoice.currency));
  } catch {
    return "nothing";
  }
  return null;
}

export const payableOnline = (invoice: PayableFields): boolean => onlinePayRefusal(invoice) === null;

/* -------------------------------------------------------------------------- */
/* S5 — a parent paying for a child                                           */
/* -------------------------------------------------------------------------- */

/** A child whose payments this viewer may see, and pay from their own login. */
export type MoneyChild = {
  studentId: string;
  /** Null when no name is on the account. Never substituted with the email. */
  name: string | null;
  /** The child's own address — the order's beneficiary, never its customer. */
  email: string;
};

/** A child this viewer holds at least one parent scope on, and exactly which. */
export type ViewableChild = MoneyChild & { allowed: readonly ParentScopeKey[] };

/**
 * Every child this viewer may open, with what the family rules grant on each.
 *
 * Composed from `family.ts`, the same way the Account page composes it, and
 * deciding nothing itself: `childSwitcher` keeps only households where the
 * viewer has an ACTIVE parent or guardian place, `parentScope` judges that
 * place, and `parentCanSee` reads each scope off the verdict. A child whose
 * verdict grants nothing is left out — not listed with an empty grant —
 * because a name beside a list of denials has already told the viewer the one
 * thing worth protecting.
 *
 * A child in two households (separated parents, the viewer in both) is one
 * entry holding what either place grants. Each membership is a grant in its
 * own right, and two entries would be two buttons for one account.
 */
export function childScopes(
  families: readonly FamilyRow[],
  viewerId: string,
  now: Date,
): { studentId: string; name: string | null; allowed: ParentScopeKey[] }[] {
  const out = new Map<string, { studentId: string; name: string | null; allowed: Set<ParentScopeKey> }>();

  for (const option of childSwitcher(families, { userId: viewerId }, now)) {
    // The place that is IN FORCE: a parent who left and rejoined has two rows,
    // and judging the ended one would lock them out of their own child.
    const parent = families
      .find((family) => family.id === option.familyId)
      ?.members.find((member) => member.userId === viewerId && membershipState(member, now) === "active");
    if (!parent) continue;

    const scope = parentScope(
      { userId: option.studentId, familyId: option.familyId },
      parent,
      parent.permissions ?? null,
      now,
    );
    const granted = PARENT_SCOPES.filter((key) => parentCanSee(scope, key));
    if (granted.length === 0) continue;

    const held = out.get(option.studentId) ?? {
      studentId: option.studentId,
      name: option.name,
      allowed: new Set<ParentScopeKey>(),
    };
    for (const key of granted) held.allowed.add(key);
    out.set(option.studentId, held);
  }

  return [...out.values()].map((row) => ({
    studentId: row.studentId,
    name: row.name,
    allowed: PARENT_SCOPES.filter((key) => row.allowed.has(key)),
  }));
}

/**
 * What each page that honours `?child=` shows, as the scopes it needs — every
 * one of them, or the page refuses.
 *
 * Classes needs `attendance` as well as `classes` because the page is both:
 * each past class carries its mark, so a grant of one without the other would
 * otherwise be answered with a filtered page, and a filtered page reads as
 * "nothing was marked" rather than "not shared with you".
 */
export const VIEW_SCOPES = {
  classes: ["classes", "attendance"],
  money: ["money"],
} as const satisfies Record<string, readonly ParentScopeKey[]>;

export function canOpen(child: { allowed: readonly ParentScopeKey[] }, needs: readonly ParentScopeKey[]): boolean {
  return needs.every((key) => child.allowed.includes(key));
}

/**
 * Whose record a page shows for `?child=`: the viewer's own, a child's, or a
 * refusal — the one rule every child-aware page asks.
 *
 * Refused means the page reads NOTHING under that id, not a slice of it, and
 * it is the same answer for a child who is not this viewer's, a child whose
 * grant lacks a scope the page needs, and an id that is nobody's — so the
 * page cannot be used to find out which ids are real. `?child=` naming the
 * viewer is their own page, not a refusal.
 */
export function childView<T extends { studentId: string; allowed: readonly ParentScopeKey[] }>(
  viewerId: string,
  asked: string | readonly string[] | null | undefined,
  children: readonly T[],
  needs: readonly ParentScopeKey[],
): { child: T | null; refused: boolean } {
  const wanted = (typeof asked === "string" ? asked : asked?.[0])?.trim();
  if (!wanted || wanted === viewerId) return { child: null, refused: false };

  const child = children.find((row) => row.studentId === wanted);
  return child && canOpen(child, needs) ? { child, refused: false } : { child: null, refused: true };
}

/**
 * The children whose money this viewer holds the `money` scope on.
 *
 * Money is always-on for a linked parent today, so this refuses nothing
 * `childScopes` allowed — it filters anyway, because the day `money` becomes
 * optional this keeps refusing correctly without anyone remembering to edit it.
 */
export function moneyChildren(
  families: readonly FamilyRow[],
  viewerId: string,
  now: Date,
): { studentId: string; name: string | null }[] {
  return childScopes(families, viewerId, now)
    .filter((child) => canOpen(child, VIEW_SCOPES.money))
    .map(({ studentId, name }) => ({ studentId, name }));
}

/** Every household the viewer is in, read once; the rules decide the rest. */
export async function loadChildren(viewerId: string, now: Date = new Date()): Promise<ViewableChild[]> {
  if (!viewerId) return [];

  try {
    const rows = await prisma.family.findMany({
      where: { members: { some: { userId: viewerId } } },
      take: 10,
      select: {
        id: true,
        name: true,
        members: {
          select: {
            familyId: true,
            userId: true,
            role: true,
            permissions: true,
            joinedAt: true,
            leftAt: true,
            user: { select: { firstName: true, lastName: true, email: true } },
          },
        },
      },
    });

    const emails = new Map<string, string>();
    const families: FamilyRow[] = rows.map((row) => ({
      id: row.id,
      name: row.name,
      members: row.members.map((member) => {
        emails.set(member.userId, member.user.email);
        const name = [member.user.firstName, member.user.lastName].filter(Boolean).join(" ").trim();
        return {
          familyId: member.familyId,
          userId: member.userId,
          role: member.role,
          // Unknown on purpose; `sanitiseParentPermissions` decides what it means.
          permissions: member.permissions as Readonly<Record<string, unknown>> | null,
          joinedAt: member.joinedAt,
          leftAt: member.leftAt,
          displayName: name || null,
        };
      }),
    }));

    return childScopes(families, viewerId, now).map((child) => ({
      ...child,
      email: emails.get(child.studentId) ?? "",
    }));
  } catch (error) {
    if (isMissingSchema(error)) return [];
    throw error;
  }
}

/** The children this viewer may pay for. */
export async function loadMoneyChildren(viewerId: string, now: Date = new Date()): Promise<MoneyChild[]> {
  return (await loadChildren(viewerId, now))
    .filter((child) => canOpen(child, VIEW_SCOPES.money))
    .map(({ studentId, name, email }) => ({ studentId, name, email }));
}

/**
 * The child this package belongs to, when the viewer may pay for it.
 *
 * The package is looked up by id alone and then judged, rather than scoped in
 * the WHERE, because the question is not "is this mine" — the viewer's own
 * packages never reach here — but "is it a child's I hold the money scope on".
 * Null for anything else, with nothing to tell a foreign package from a
 * missing one.
 */
export async function loadPayingFor(viewerId: string, packageId: string): Promise<MoneyChild | null> {
  if (!viewerId || !packageId) return null;

  const row = await prisma.tuitionPackage
    .findUnique({ where: { id: packageId }, select: { studentId: true } })
    .catch((error: unknown) => {
      if (isMissingSchema(error)) return null;
      throw error;
    });
  if (!row?.studentId || row.studentId === viewerId) return null;

  const children = await loadMoneyChildren(viewerId);
  return children.find((child) => child.studentId === row.studentId) ?? null;
}
