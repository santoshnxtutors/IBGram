"use server";

import type { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/db";
import { add, formatMoney, round, toMoney, toStored, type Money } from "@/lib/money/decimal";
import { ACCOUNTS, toStoredEntries } from "@/lib/money/ledger";
import { dispatchEvent } from "@/lib/notifications/event";
import { sendGuardedEmail } from "@/lib/notifications/send";
import { renderTemplate } from "@/lib/notifications/templates";
import { invoiceTotal, isInvoiceKind, isIssuable, isVoidable } from "@/lib/packages/invoice";
import { formatPaymentMethod } from "@/lib/payment-options";
import { syncPayment } from "@/lib/razorpay";
import { settleInvoicePayment, taxOut } from "@/lib/student/invoice-payment";
import {
  InvoiceNumberError,
  invoiceNumberPrefix,
  invoiceYear,
  withNumber,
} from "@/lib/packages/numbering";

import {
  AccessDeniedError,
  isMissingTableError,
  requireCapability,
  requireConfirmed,
  type StaffContext,
} from "./access";
import { AuditRequiredError, mutateAs } from "./audit";
import { REFUND_HOLDS } from "./payments";

/**
 * Invoices: raise one, issue it, void it, mark it paid with money taken offline.
 *
 * An invoice records a demand for money. It is NOT a movement of money, so
 * nothing here books cash — it was booked when the payment or the package was
 * recorded, and debiting a receivable here as well would double-count the same
 * rupees. The ledger has one entry per movement; the invoice is the paperwork
 * that explains it. The one write is the tax on an invoice marked paid
 * offline, moved out of the payment's commission and tutor's share into `tax`.
 *
 * What does need care is the number. See `src/lib/packages/numbering.ts` for
 * why it is proposed-and-retried rather than read-and-incremented.
 */

export type InvoiceActionResult =
  | { ok: true; message: string; number?: string }
  | { ok: false; error: string };

const PATH = "/admin/invoices";
const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://www.ibgram.com").replace(/\/$/, "");

/** A refusal raised inside the transaction, to roll it back. See package-actions. */
class InvoiceRefused extends Error {}

function describe(caught: unknown): string {
  if (caught instanceof InvoiceRefused) return caught.message;
  if (caught instanceof InvoiceNumberError) return caught.message;
  if (caught instanceof AuditRequiredError) return caught.message;
  if (caught instanceof AccessDeniedError) {
    return caught.reason === "no-reason"
      ? "Write a reason of at least 8 characters before confirming."
      : "You do not have access to do that.";
  }
  if (isMissingTableError(caught)) {
    return "The invoice tables are not available on this environment yet — the Phase 5 migration has not been run.";
  }
  return caught instanceof Error ? caught.message : "Something went wrong.";
}

/**
 * A plain rupee figure from a form field, or null.
 *
 * Validated as TEXT before it becomes a Decimal: `toMoney` accepts anything
 * Decimal.js parses, so `1e9` is a billion rupees on an invoice, `0x1f` is 31,
 * and `1e-9` is an invoice for nothing. The figure a customer is sent has to
 * be the figure somebody typed. `payment-actions.ts` guards its amounts the
 * same way.
 */
function amountFrom(form: FormData, key: string, fallback = ""): Money | null {
  const raw = (String(form.get(key) ?? "").trim() || fallback).replace(/,/g, "");
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(raw)) return null;
  return toMoney(raw);
}

function dateFrom(form: FormData, key: string): Date | null | undefined {
  const raw = String(form.get(key) ?? "").trim();
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * Raise an invoice.
 *
 * The number is settled by the unique index, not by us: a count of this year's
 * invoices is the opening GUESS, and a collision advances to the next
 * candidate. The retry wraps the whole `mutateAs` call rather than sitting
 * inside its transaction, which is the part that is easy to get wrong — a
 * failed INSERT poisons the surrounding Postgres transaction, so a retry
 * attempted inside it would meet "current transaction is aborted" on every
 * subsequent statement. Each attempt therefore gets its own transaction, and a
 * collision rolls back its audit row too, which is right: nothing happened.
 */
export async function createInvoiceAction(form: FormData): Promise<InvoiceActionResult> {
  try {
    const reason = String(form.get("reason") ?? "");
    const ctx = await requireConfirmed("payments.record", reason);

    const kind = String(form.get("kind") ?? "tuition").trim() || "tuition";
    if (!isInvoiceKind(kind)) return { ok: false, error: "That is not a kind of invoice." };

    const studentId = String(form.get("studentId") ?? "").trim() || null;
    const tutorId = String(form.get("tutorId") ?? "").trim() || null;
    const packageId = String(form.get("packageId") ?? "").trim() || null;
    const currency = String(form.get("currency") ?? "").trim() || "INR";
    const notes = String(form.get("notes") ?? "").trim() || null;

    if (!studentId && !tutorId) {
      // An invoice addressed to nobody cannot be sent, chased or downloaded,
      // and it still occupies a number in the sequence for ever.
      return { ok: false, error: "An invoice needs a student or a tutor to be addressed to." };
    }

    // Plain figures only. A negative cannot match, and neither can the
    // exponent notation that turns a slip of the hand into a lakh.
    const amount = amountFrom(form, "amount");
    const tax = amountFrom(form, "tax", "0");
    // `=== null`, not `!`: a Decimal zero is an object, so a truthiness check
    // here would read as "no tax given" and refuse a tax-free invoice.
    if (amount === null || tax === null) {
      return { ok: false, error: "Enter the amount and tax as plain figures in rupees, e.g. 2500.00." };
    }
    if (amount.isZero()) return { ok: false, error: "Enter an amount above zero. An invoice for nothing has nothing to collect." };

    const dueAt = dateFrom(form, "dueAt");
    if (dueAt === undefined) return { ok: false, error: "That due date could not be read." };

    const now = new Date();
    const year = invoiceYear(now);

    /**
     * The opening guess. A count races by design — two creates in the same
     * second both read the same number — which is exactly why it is only a
     * hint here and the unique index decides. A failed count costs one extra
     * attempt rather than blocking the invoice.
     */
    const issuedThisYear = await prisma.invoice
      .count({ where: { number: { startsWith: invoiceNumberPrefix(year) } } })
      .catch(() => 0);

    const created = await withNumber({ year, startSequence: issuedThisYear + 1 }, (number) =>
      mutateAs(ctx, {
        action: "invoice.create",
        entityType: "Invoice",
        reason,
        metadata: {
          number,
          kind,
          amount: toStored(amount),
          tax: toStored(tax),
          currency,
          studentId,
          tutorId,
          packageId,
        },
        run: (tx) =>
          tx.invoice.create({
            data: {
              number,
              kind,
              studentId,
              tutorId,
              packageId,
              // Never from the form, which has no such field: a payment is
              // linked by the writes that check it (checkout, Pay now, Mark
              // paid (offline)). One linked here could be another invoice's.
              paymentId: null,
              amount: toStored(amount),
              tax: toStored(tax),
              currency,
              // Raised as a draft. Issuing is a separate, logged act, so an
              // invoice cannot reach a customer because somebody was filling
              // in a form and pressed Enter.
              status: "draft",
              issuedAt: now,
              dueAt,
              notes,
            },
            select: { id: true, number: true },
          }),
      }),
    );

    revalidatePath(PATH);
    return { ok: true, message: `Invoice ${created.number} raised as a draft.`, number: created.number };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Issue a draft.
 *
 * `status: "draft"` sits in the `where`, so a double-submit issues it once:
 * the second request matches no row rather than moving `issuedAt` forward and
 * resetting the clock on a demand that has already been sent.
 */
export async function issueInvoiceAction(form: FormData): Promise<InvoiceActionResult> {
  try {
    const reason = String(form.get("reason") ?? "");
    const ctx = await requireConfirmed("payments.record", reason);

    const id = String(form.get("id") ?? "").trim();
    if (!id) return { ok: false, error: "Which invoice?" };

    const dueAt = dateFrom(form, "dueAt");
    if (dueAt === undefined) return { ok: false, error: "That due date could not be read." };

    const before = await prisma.invoice.findUnique({
      where: { id },
      select: { id: true, number: true, status: true, dueAt: true, studentId: true, payerUserId: true },
    });
    if (!before) return { ok: false, error: "That invoice no longer exists." };
    if (!isIssuable(before.status)) {
      return { ok: false, error: `This invoice is already ${before.status}.` };
    }

    const now = new Date();
    await mutateAs(ctx, {
      action: "invoice.issue",
      entityType: "Invoice",
      entityId: id,
      reason,
      before: { status: before.status, dueAt: before.dueAt },
      after: { status: "issued", dueAt: dueAt ?? before.dueAt },
      metadata: { number: before.number },
      run: async (tx) => {
        const applied = await tx.invoice.updateMany({
          where: { id, status: "draft" },
          data: { status: "issued", issuedAt: now, ...(dueAt ? { dueAt } : {}) },
        });
        if (applied.count === 0) {
          throw new InvoiceRefused(
            "This invoice changed while you were looking at it — it may already have been issued. Reload and check.",
          );
        }
        return applied;
      },
    });

    // After the commit, and never able to un-issue it: a failed send is
    // reported to the operator and sits in the email log for a retry.
    const { message: sent, emailedUserIds } = await emailIssuedInvoice(id);

    // For the notification matrix (an in-app line, a staff copy). Never
    // throws; not raised without an account to name, because a `student`
    // rule with no ids resolves to every student.
    const issuedTo = [...new Set([before.payerUserId, before.studentId])].filter((who): who is string => Boolean(who));
    if (issuedTo.length > 0) {
      await dispatchEvent({
        type: "invoice.issued",
        subjectType: "Invoice",
        subjectId: id,
        // Already emailed above, so a rule's email to them would be a second copy.
        payload: { userIds: issuedTo, emailedUserIds, number: before.number },
      });
    }

    revalidatePath(PATH);
    return {
      ok: true,
      message: `Invoice ${before.number} issued. ${sent}`,
      number: before.number,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Email an issued invoice to whoever pays it: the recorded payer (a parent),
 * else the student. Through the guarded sender, so it lands in the email log
 * (`OutboundMessage`) with its template key like every other send. Returns a
 * sentence for the operator, and who now has (or is queued for) the email;
 * never throws.
 */
async function emailIssuedInvoice(id: string): Promise<{ message: string; emailedUserIds: string[] }> {
  const not = (message: string) => ({ message, emailedUserIds: [] as string[] });
  try {
    const invoice = await prisma.invoice.findUnique({
      where: { id },
      select: { number: true, amount: true, tax: true, currency: true, dueAt: true, studentId: true, payerUserId: true },
    });
    const payerId = invoice?.payerUserId ?? invoice?.studentId ?? null;
    if (!invoice || !payerId) return not("Not emailed: the invoice has no student or payer to send it to.");
    const payer = await prisma.user.findUnique({
      where: { id: payerId },
      select: { email: true, firstName: true, lastName: true, deletedAt: true },
    });
    if (!payer || payer.deletedAt || !payer.email || payer.email.endsWith(".invalid")) {
      return not("Not emailed: the payer has no usable email address.");
    }
    const rendered = await renderTemplate("invoice.issued", {
      name: [payer.firstName, payer.lastName].filter(Boolean).join(" "),
      number: invoice.number,
      amount: formatMoney(toMoney(invoice.amount).plus(toMoney(invoice.tax)), invoice.currency),
      dueOn: invoice.dueAt
        ? new Intl.DateTimeFormat("en-IN", { dateStyle: "long", timeZone: "Asia/Kolkata" }).format(invoice.dueAt)
        : "",
      // Straight to this invoice, where it can be paid or saved as a PDF.
      ctaHref: `${SITE}/student/payments/invoices/${encodeURIComponent(id)}/`,
    });
    if (!rendered) return not("Not emailed: the invoice template is disabled.");
    const result = await sendGuardedEmail({
      eventType: "invoice.issued",
      to: payer.email,
      templateKey: "invoice.issued",
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
    });
    if (result.ok) return { message: `Emailed to ${payer.email}.`, emailedUserIds: [payerId] };
    return {
      message: `Not emailed (${result.status}): ${result.detail} See the email centre.`,
      // "queued" is the hourly cap holding it: the drain sends it later.
      emailedUserIds: result.status === "queued" ? [payerId] : [],
    };
  } catch (caught) {
    console.error(`[invoices] emailing ${id} failed:`, caught);
    return not("Not emailed: the send failed. See the email centre.");
  }
}

/**
 * Void an invoice.
 *
 * Voided, never deleted: the number stays, pointing at a row that says it was
 * cancelled and why. A deleted invoice leaves a hole in the sequence, and a
 * hole in an invoice sequence is the first thing an auditor asks about.
 *
 * A PAID invoice cannot be voided — that is a refund, with its own approval.
 * Allowing it here would be the cheap route round that approval, and it would
 * erase the paperwork for money we are holding.
 */
export async function voidInvoiceAction(form: FormData): Promise<InvoiceActionResult> {
  try {
    const reason = String(form.get("reason") ?? "");
    const ctx = await requireConfirmed("payments.record", reason);

    const id = String(form.get("id") ?? "").trim();
    if (!id) return { ok: false, error: "Which invoice?" };

    const before = await prisma.invoice.findUnique({
      where: { id },
      select: { id: true, number: true, status: true, notes: true, payment: { select: { orderId: true, status: true } } },
    });
    if (!before) return { ok: false, error: "That invoice no longer exists." };

    /**
     * An issued invoice may have a card payment open on it
     * (`startInvoicePayment`), captured with the webhook still on its way. Read
     * it from the gateway first, and settle the invoice if the money is in. A
     * pending one does not block the void: an abandoned checkout stays pending
     * for ever, and a capture after the void is flagged by settleInvoicePayment.
     */
    let paid = before.status === "paid";
    if (before.status === "issued" && before.payment) {
      const latest = await syncPayment(before.payment.orderId).catch(() => null);
      paid = (latest ?? before.payment).status === "paid";
      if (paid) await settleInvoicePayment(before.payment.orderId).catch(() => null);
    }
    if (paid) {
      return {
        ok: false,
        error: "This invoice has been paid. Refund the payment instead — voiding it would remove the record of money we are holding.",
      };
    }
    if (!isVoidable(before.status)) {
      return { ok: false, error: `This invoice is already ${before.status}.` };
    }

    await mutateAs(ctx, {
      action: "invoice.void",
      entityType: "Invoice",
      entityId: id,
      reason,
      before: { status: before.status },
      after: { status: "void" },
      metadata: { number: before.number },
      run: async (tx) => {
        const applied = await tx.invoice.updateMany({
          // Both voidable statuses in the `where`, so a concurrent "paid"
          // write wins and this one refuses rather than voiding money.
          where: { id, status: { in: ["draft", "issued"] } },
          data: { status: "void" },
        });
        if (applied.count === 0) {
          throw new InvoiceRefused(
            "This invoice changed while you were looking at it — it may have been paid or already voided. Reload and check.",
          );
        }
        return applied;
      },
    });

    revalidatePath(PATH);
    return { ok: true, message: `Invoice ${before.number} voided. The number is kept.`, number: before.number };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

type PayableInvoice = {
  studentId: string | null;
  payerUserId: string | null;
  tutorId: string | null;
  amount: Money;
  tax: Money;
  currency: string;
};

/** Settled by its package sale, never by a recorded payment. `onlinePayRefusal` reads it the same way. */
function forPackage(invoice: { kind: string; packageId: string | null }): boolean {
  return Boolean(invoice.packageId) || invoice.kind === "package";
}

/**
 * The recorded payments that may mark this invoice paid offline.
 *
 * Paid, in its currency and for exactly its total, from the student, the payer
 * or anyone still in a family with the student, or a transfer recorded under
 * an email no account has (`manualOrderId` names those `manual-…`). Booked to
 * this invoice's tutor, or to no tutor when it names none: one booked to
 * another tutor pays them, and one booked to nobody pays no tutor, so neither
 * closes this tutor's invoice. And not already doing another job: on a live
 * invoice, behind a package, or being refunded. Card money captured after its
 * own invoice closed qualifies, since at most a void invoice points at it:
 * that is how it is counted towards what the family owes.
 */
async function usablePayments(invoice: PayableInvoice): Promise<Prisma.PaymentWhereInput> {
  const family = new Set([invoice.studentId, invoice.payerUserId].filter((id): id is string => Boolean(id)));
  if (invoice.studentId) {
    const members = await prisma.familyMember.findMany({
      where: { leftAt: null, family: { members: { some: { userId: invoice.studentId, leftAt: null } } } },
      select: { userId: true },
    });
    for (const member of members) family.add(member.userId);
  }
  const ids = [...family];
  return {
    status: "paid",
    currency: invoice.currency,
    amount: toStored(invoiceTotal(invoice.amount, invoice.tax)),
    tutorId: invoice.tutorId,
    OR: [
      ...(ids.length > 0 ? [{ studentId: { in: ids } }, { payerUserId: { in: ids } }] : []),
      { studentId: null, payerUserId: null, orderId: { startsWith: "manual-" } },
    ],
    invoices: { none: { status: { not: "void" } } },
    packages: { none: {} },
    refunds: { none: { status: { in: [...REFUND_HOLDS] } } },
  };
}

/**
 * Mark an issued invoice paid with money received outside the website.
 *
 * Any invoice but a package one is linked to a payment already on record
 * (`usablePayments`): a bank transfer entered on the payments desk, which
 * booked the cash and the tutor's share when it was recorded, so the money is
 * in the ledger once. Without this a transfer left the invoice issued, Pay now
 * stayed live, and a card payment booked the money and the tutor's share
 * again. If the invoice carries tax, that tax moves out of the payment's
 * commission and tutor's share into `tax` (`taxOut`), in the same transaction.
 *
 * A package invoice is settled by its package sale (`settleByPackageSale`):
 * the sale booked the cash, so a recorded payment linked as well booked the
 * money and the tutor's share twice.
 *
 * A checkout open on the invoice is read from the gateway first, as the void
 * does: if that money is in, the invoice is settled by it and this refuses. A
 * pending one does not block it. The invoice lets go of it, and a capture or a
 * hand mark on it later is flagged by `settleInvoicePayment`, which finds the
 * invoice from this action's audit row (`replacedOrderId`).
 */
export async function markInvoicePaidOfflineAction(form: FormData): Promise<InvoiceActionResult> {
  try {
    const reason = String(form.get("reason") ?? "");
    const ctx = await requireConfirmed("payments.record", reason);

    const id = String(form.get("id") ?? "").trim();
    if (!id) return { ok: false, error: "Which invoice?" };
    const paymentId = String(form.get("paymentId") ?? "").trim();

    const before = await prisma.invoice.findUnique({
      where: { id },
      select: {
        number: true,
        kind: true,
        status: true,
        amount: true,
        tax: true,
        currency: true,
        studentId: true,
        payerUserId: true,
        tutorId: true,
        packageId: true,
        paymentId: true,
        payment: { select: { orderId: true, status: true, gatewayPaymentId: true } },
      },
    });
    if (!before) return { ok: false, error: "That invoice no longer exists." };
    if (before.status !== "issued") {
      return { ok: false, error: `Only an issued invoice can be marked paid. This one is ${before.status}.` };
    }
    const byPackage = forPackage(before);
    if (byPackage && paymentId) {
      return {
        ok: false,
        error:
          "This is a package invoice, so it is settled by its package sale, not by a recorded payment. Reload it and use Mark paid: settled by the package sale.",
      };
    }
    if (!byPackage && !paymentId) return { ok: false, error: "Choose the recorded payment that paid this invoice." };

    if (before.payment) {
      const order = before.payment.orderId;
      const latest = await syncPayment(order).catch(() => null);
      const open = latest ?? before.payment;
      if (open.status === "paid") {
        const outcome = await settleInvoicePayment(order).catch(() => null);
        // Said as it happened: a card capture, or staff marking the order paid on the payments desk.
        const how = open.gatewayPaymentId ? `paid by card (order ${order})` : `paid: staff marked its order ${order} paid`;
        const now =
          outcome === "settled" || outcome === "already"
            ? ", so it is now marked paid with that payment."
            : ". Reload it to check it now shows as paid.";
        const unused = paymentId
          ? " The payment you chose was not used: refund it, or use it on another invoice."
          : " Nothing was settled against the package sale.";
        return { ok: false, error: `This invoice has already been ${how}${now}${unused}` };
      }
    }

    if (byPackage) return await settleByPackageSale(ctx, id, before, reason);

    const usable = await usablePayments(before);
    const chosen = await prisma.payment.findFirst({
      where: { id: paymentId, ...usable },
      select: {
        id: true,
        orderId: true,
        tutorId: true,
        paidAt: true,
        createdAt: true,
        paymentMethod: true,
        bankReference: true,
      },
    });
    if (!chosen) {
      const tutor = before.tutorId ? "booked to this invoice's tutor" : "booked to no tutor";
      return {
        ok: false,
        error: `That payment cannot pay this invoice. It has to be recorded as paid, for exactly the invoice total, by this family, ${tutor}, and not already used for another invoice, a package or a refund. Reload and choose again.`,
      };
    }

    const tax = round(toMoney(before.tax));
    const taxEntries = tax.isZero() ? [] : await taxOut(id, before, chosen);

    await mutateAs(ctx, {
      action: "invoice.paid_offline",
      entityType: "Invoice",
      entityId: id,
      reason,
      before: { status: before.status, paymentId: before.paymentId },
      after: { status: "paid", paymentId: chosen.id },
      metadata: {
        number: before.number,
        source: "staff-recorded",
        method: chosen.paymentMethod,
        reference: chosen.bankReference,
        orderId: chosen.orderId,
        // The card checkout this replaces, if one was open.
        replacedOrderId: before.payment?.orderId ?? null,
        ...(taxEntries.length > 0 ? { taxHeld: toStored(tax) } : {}),
      },
      run: async (tx) => {
        // The invoice's lock (Pay now and the settle take it too), then the
        // payment's, so one transfer cannot mark two invoices paid.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`invoice:${id}`}))`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`invoice-payment:${chosen.id}`}))`;
        const still = await tx.payment.findFirst({ where: { id: chosen.id, ...usable }, select: { id: true } });
        if (!still) {
          throw new InvoiceRefused("That payment was used for another invoice a moment ago. Reload and choose again.");
        }
        const applied = await tx.invoice.updateMany({
          // The order read from the gateway above, not one opened since.
          where: { id, status: "issued", paymentId: before.paymentId },
          data: { status: "paid", paidAt: chosen.paidAt ?? new Date(), paymentId: chosen.id },
        });
        if (applied.count === 0) {
          throw new InvoiceRefused(
            "This invoice changed while you were looking at it — it may have been paid or voided. Reload and check.",
          );
        }
        // Once: only the write that turned the invoice paid gets here.
        if (taxEntries.length > 0) await tx.ledgerEntry.createMany({ data: toStoredEntries(taxEntries) });
        return applied;
      },
    });

    revalidatePath(PATH);
    revalidatePath(`${PATH}/${id}`);
    return {
      ok: true,
      message:
        taxEntries.length > 0
          ? `Invoice ${before.number} marked paid with ${chosen.orderId}. Its ${formatMoney(tax, before.currency)} tax moved out of the commission and the tutor's share into tax held for the authority; the rest was booked when the payment was recorded.`
          : `Invoice ${before.number} marked paid with ${chosen.orderId}. Nothing new went into the ledger: that money was booked when it was recorded.`,
      number: before.number,
    };
  } catch (caught) {
    return { ok: false, error: describe(caught) };
  }
}

/**
 * Mark a package invoice paid against its package's sale, which booked the
 * money when the package was sold (`createPackageAction`, a top-up, or
 * checkout). No payment is linked and nothing is posted.
 *
 * Refused unless the package's sales on the books cover this invoice and the
 * ones already paid against them: a package assigned rather than sold has no
 * sale, and two invoices for one sale are one too many. And refused with tax,
 * which a package sale does not book.
 *
 * ponytail: reads the package's own sales. One moved on by a transfer (its sale
 * sits on the package it replaced) is refused, and a person settles it.
 */
async function settleByPackageSale(
  ctx: StaffContext,
  id: string,
  before: {
    number: string;
    status: string;
    amount: Money;
    tax: Money;
    currency: string;
    packageId: string | null;
    paymentId: string | null;
    payment: { orderId: string } | null;
  },
  reason: string,
): Promise<InvoiceActionResult> {
  if (!before.packageId) {
    return {
      ok: false,
      error:
        "This package invoice names no package, so there is no sale to settle it against. Void it and raise it again with its package chosen.",
    };
  }
  if (!toMoney(before.tax).isZero()) {
    return {
      ok: false,
      error:
        "This package invoice carries tax, and a package sale books none, so it cannot be settled against the sale until finance decides how tax on packages is booked. If the tax was a mistake, void it and raise it again without tax.",
    };
  }
  const pkg = await prisma.tuitionPackage.findUnique({
    where: { id: before.packageId },
    select: { id: true, subject: true, sessionsTotal: true, paymentId: true },
  });
  if (!pkg) return { ok: false, error: "That invoice's package no longer exists. Reload and check." };

  const label = `${pkg.sessionsTotal} sessions${pkg.subject ? ` · ${pkg.subject}` : ""}`;
  const total = invoiceTotal(before.amount, before.tax);

  await mutateAs(ctx, {
    action: "invoice.paid_offline",
    entityType: "Invoice",
    entityId: id,
    reason,
    before: { status: before.status, paymentId: before.paymentId },
    after: { status: "paid", paymentId: null },
    metadata: {
      number: before.number,
      source: "package sale",
      method: "package_sale",
      packageId: pkg.id,
      package: label,
      // The card checkout this replaces, if one was open.
      replacedOrderId: before.payment?.orderId ?? null,
    },
    run: async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`invoice:${id}`}))`;
      // The package's too, so two of its invoices cannot both take the same sale.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`invoice-package:${pkg.id}`}))`;
      const sales = await tx.ledgerEntry.findMany({
        where: {
          account: ACCOUNTS.deferredRevenue,
          currency: before.currency,
          credit: { gt: 0 },
          // Its own sale and top-ups, or the checkout payment booked straight to deferred revenue.
          OR: [
            { refType: "TuitionPackage", refId: pkg.id },
            ...(pkg.paymentId ? [{ refType: "Payment", refId: pkg.paymentId }] : []),
          ],
        },
        select: { credit: true },
      });
      const paid = await tx.invoice.findMany({
        where: { packageId: pkg.id, currency: before.currency, status: "paid" },
        select: { amount: true, tax: true },
      });
      const booked = add(...sales.map((row) => toMoney(row.credit)));
      const taken = add(...paid.map((row) => invoiceTotal(row.amount, row.tax)));
      if (add(taken, total).greaterThan(booked)) {
        throw new InvoiceRefused(
          booked.isZero()
            ? `No sale of this package in ${before.currency} is on the books (one assigned rather than sold has none), so this invoice cannot be settled against it. Void it if nothing is owed; otherwise leave it issued and take it to finance.`
            : `This package's sales on the books come to ${formatMoney(booked, before.currency)} and invoices already paid against them take ${formatMoney(taken, before.currency)}, so this invoice's ${formatMoney(total, before.currency)} is not covered. Void it if it repeats another invoice; otherwise leave it issued and take it to finance.`,
        );
      }
      const applied = await tx.invoice.updateMany({
        // The order read from the gateway above, not one opened since.
        where: { id, status: "issued", paymentId: before.paymentId },
        data: { status: "paid", paidAt: new Date(), paymentId: null },
      });
      if (applied.count === 0) {
        throw new InvoiceRefused(
          "This invoice changed while you were looking at it — it may have been paid or voided. Reload and check.",
        );
      }
      return applied;
    },
  });

  revalidatePath(PATH);
  revalidatePath(`${PATH}/${id}`);
  return {
    ok: true,
    message: `Invoice ${before.number} marked paid against the sale of package ${label}. No payment was linked and nothing went into the ledger: the sale booked that money.`,
    number: before.number,
  };
}

const PAID_ON = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });

/**
 * What the invoice page offers to Mark paid (offline): `usablePayments`, which
 * the action checks again. Behind the action's own capability. None for a
 * package invoice, which its package sale settles.
 */
export async function offlinePaymentChoices(invoiceId: string): Promise<{ id: string; label: string }[]> {
  await requireCapability("payments.record");
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    select: {
      status: true,
      kind: true,
      packageId: true,
      amount: true,
      tax: true,
      currency: true,
      studentId: true,
      payerUserId: true,
      tutorId: true,
    },
  });
  if (invoice?.status !== "issued" || forPackage(invoice)) return [];
  const rows = await prisma.payment.findMany({
    where: await usablePayments(invoice),
    orderBy: { paidAt: "desc" },
    take: 20,
    select: { id: true, orderId: true, customerName: true, paymentMethod: true, bankReference: true, paidAt: true },
  });
  return rows.map((row) => ({
    id: row.id,
    label: [
      row.customerName,
      formatPaymentMethod(row.paymentMethod),
      row.bankReference ?? row.orderId,
      row.paidAt ? PAID_ON.format(row.paidAt) : null,
    ]
      .filter(Boolean)
      .join(" · "),
  }));
}
