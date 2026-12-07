import { add, round, toMoney, type Money } from "@/lib/money/decimal";

/**
 * What an invoice may say, and what it adds up to.
 *
 * Here rather than inside the action module or the page, because all three need
 * the same vocabulary: the action validates against it, the screen builds its
 * filter tabs from it, and the printable view labels a row with it. The one
 * time this console kept two copies of a status list, one of them gained a
 * value the other rejected and the filter silently showed nothing.
 */

/** Mirrors the comment on `Invoice.kind`. */
export const INVOICE_KINDS = ["tuition", "package", "adjustment", "payout"] as const;
export type InvoiceKind = (typeof INVOICE_KINDS)[number];

/** Mirrors the comment on `Invoice.status`. */
export const INVOICE_STATUSES = ["draft", "issued", "paid", "void"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export function isInvoiceKind(value: string): value is InvoiceKind {
  return (INVOICE_KINDS as readonly string[]).includes(value);
}

export function isInvoiceStatus(value: string): value is InvoiceStatus {
  return (INVOICE_STATUSES as readonly string[]).includes(value);
}

/**
 * Only a draft can be issued.
 *
 * Re-issuing an invoice that is already out would move `issuedAt` and reset
 * the due date, which is how a customer ends up chased for an invoice that is
 * months old and looks a week old.
 */
export function isIssuable(status: string): boolean {
  return status === "draft";
}

/**
 * A paid invoice is never voided.
 *
 * Voiding one would delete the paper trail for money we are holding. Giving
 * that money back is a refund, which is a different action with its own
 * approval; this predicate is what stops the cheaper-looking route.
 */
export function isVoidable(status: string): boolean {
  return status === "draft" || status === "issued";
}

/**
 * Amount plus tax, as a Decimal.
 *
 * `amount` is net and `tax` is carried separately so a GST change does not
 * require re-deriving history from a blended total — which means the total a
 * customer actually owes exists in exactly one place, this function, rather
 * than being `a + b` in the list, the detail view and the print layout.
 */
export function invoiceTotal(amount: Money | number | string, tax: Money | number | string): Money {
  return round(add(toMoney(amount), toMoney(tax)));
}
