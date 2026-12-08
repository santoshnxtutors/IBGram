"use server";

import { revalidatePath } from "next/cache";

import { prisma } from "@/lib/db";
import { formatMoney, toMoney, toStored, type Money } from "@/lib/money/decimal";
import { dispatchEvent } from "@/lib/notifications/event";
import { sendGuardedEmail } from "@/lib/notifications/send";
import { renderTemplate } from "@/lib/notifications/templates";
import { isInvoiceKind, isIssuable, isVoidable } from "@/lib/packages/invoice";
import {
  InvoiceNumberError,
  invoiceNumberPrefix,
  invoiceYear,
  withNumber,
} from "@/lib/packages/numbering";

import { AccessDeniedError, isMissingTableError, requireConfirmed } from "./access";
import { AuditRequiredError, mutateAs } from "./audit";

/**
 * Invoices: raise one, issue it, void it.
 *
 * An invoice records a demand for money. It is NOT a movement of money, so
 * nothing here writes to the ledger — the cash was booked when the payment or
 * the package was recorded, and debiting a receivable here as well would
 * double-count the same rupees. The ledger has one entry per movement; the
 * invoice is the paperwork that explains it.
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
    const paymentId = String(form.get("paymentId") ?? "").trim() || null;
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
              paymentId,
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
      ctaHref: `${SITE}/student/payments/`,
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
      select: { id: true, number: true, status: true, notes: true },
    });
    if (!before) return { ok: false, error: "That invoice no longer exists." };
    if (before.status === "paid") {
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
